// Thing service — business logic layer

pub mod derived_validation;
pub mod export_template;
pub mod import_export;

use std::sync::Arc;

use sqlx::SqlitePool;
use tinyiothub_core::models::{thing_command::CreateThingCommandRequest, thing_property::CreateThingPropertyRequest};

use super::{
    errors::ThingError,
    hooks::CreationMode,
    summary::{self, StubLlmClient, SummaryComputer},
};
use crate::domains::thing::types::CreateThingRequest;
use crate::domains::thing::types::ListThingsParams;
use crate::domains::thing::types::ListThingsResult;
use crate::domains::thing::types::ThingProfileResponse;
use crate::domains::thing::types::ThingResource;
use crate::domains::thing::types::ThingResponse;
use crate::domains::thing::types::ThingRow;
use crate::domains::thing::types::ThingTreeNode;
use crate::domains::thing::types::ThingType;
use crate::domains::thing::types::UpdateThingRequest;
use tinyiothub_storage::Db;

pub struct ThingService {
    db: Db,
    pool: SqlitePool,
    summary_computer: SummaryComputer,
    /// E4a declaration seam — injected by the composition layer. None means
    /// the access service is not wired (tests / degraded paths).
    declaration_hook: parking_lot::RwLock<Option<Arc<dyn super::hooks::ThingDeclarationHook>>>,
}

impl ThingService {
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            db: Db::new(pool.clone()),
            pool,
            summary_computer: SummaryComputer::new(),
            declaration_hook: parking_lot::RwLock::new(None),
        }
    }

    pub fn set_declaration_hook(&self, hook: Arc<dyn super::hooks::ThingDeclarationHook>) {
        *self.declaration_hook.write() = Some(hook);
    }

    // ──────────────────────────────────────────
    // List
    // ──────────────────────────────────────────

    /// Active alarm counts for a page of devices (one batch query).
    pub async fn active_alarm_counts(&self, thing_ids: &[String]) -> std::collections::HashMap<String, u32> {
        match self.db.count_active_alarms_by_things(thing_ids).await {
            Ok(counts) => counts,
            Err(error) => {
                tracing::warn!(%error, "count active alarms for list_devices failed");
                std::collections::HashMap::new()
            }
        }
    }

    pub async fn list_things(
        &self,
        workspace_id: &str,
        params: &ListThingsParams,
    ) -> Result<ListThingsResult, ThingError> {
        let (rows, total) = self.db.list_things(workspace_id, params).await?;
        let limit = params.limit();
        let offset = params.offset();

        // Tags + breadcrumbs for the whole page in ONE query each (T11 — was
        // one recursive CTE per row); DB errors surface instead of being
        // swallowed into empty breadcrumbs/tags.
        let thing_ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        let tags_map = self.db.load_thing_tags_batch(&thing_ids).await?;
        let ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
        let mut breadcrumbs = self.db.get_thing_breadcrumbs(&ids, 10).await?;

        let mut items: Vec<ThingResponse> = Vec::with_capacity(rows.len());
        for row in &rows {
            let breadcrumb = breadcrumbs.remove(&row.id).unwrap_or_default();
            let mut resp = Self::row_to_response(row, breadcrumb);
            resp.tags = tags_map.get(&row.id).cloned().unwrap_or_default();
            items.push(resp);
        }

        let unassigned = self.db.list_unassigned_thing_resources(workspace_id).await?.len() as u64;

        Ok(ListThingsResult {
            items,
            total,
            limit,
            offset,
            unassigned_resource_count: unassigned,
        })
    }

    // ──────────────────────────────────────────
    // Get
    // ──────────────────────────────────────────

    pub async fn get_thing(&self, id: &str, workspace_id: &str) -> Result<ThingResponse, ThingError> {
        let mut row = self
            .db
            .find_thing_by_id_scoped(id, workspace_id)
            .await?
            .ok_or_else(|| ThingError::NotFound(id.to_string()))?;

        // Lazy summary compute: trigger if status is not 'ok'
        if row.summary_status.as_deref() != Some("ok") {
            let llm = StubLlmClient;
            match self.summary_computer.get_or_compute(id, &self.pool, &llm).await {
                Ok(Some(summary)) => {
                    row.ontology_summary = Some(summary);
                    row.summary_status = Some("ok".to_string());
                }
                Ok(None) => { /* thing not found (should not happen) */ }
                Err(e) => {
                    tracing::warn!(?e, thing_id = %id, "Failed to compute ontology summary");
                }
            }
        }

        let breadcrumb = self.db.get_thing_breadcrumb(id, 10).await.unwrap_or_default();

        // Load tags for the single thing
        let tags_map = self.db.load_thing_tags_batch(&[id]).await?;
        let mut resp = Self::row_to_response(&row, breadcrumb);
        resp.tags = tags_map.get(id).cloned().unwrap_or_default();
        resp.knowledge_docs = self.load_knowledge_docs(id).await;

        Ok(resp)
    }

    /// Full profile: thing + properties + recent events + knowledge docs.
    pub async fn get_thing_profile(&self, id: &str, workspace_id: &str) -> Result<ThingProfileResponse, ThingError> {
        let mut thing = self.get_thing(id, workspace_id).await?;

        let properties = self.load_properties(id).await.unwrap_or_default();
        let actions = self.load_actions(id).await.unwrap_or_default();
        let recent_events = self.load_recent_events(id).await.unwrap_or_default();
        let knowledge_docs = thing.knowledge_docs.take().unwrap_or_default();

        Ok(ThingProfileResponse {
            thing,
            properties: Some(properties),
            actions: Some(actions),
            recent_events: Some(recent_events),
            knowledge_docs: Some(knowledge_docs),
        })
    }

    // ──────────────────────────────────────────
    // Tree
    // ──────────────────────────────────────────

    pub async fn get_thing_tree(
        &self,
        workspace_id: &str,
        root_id: Option<&str>,
        depth: Option<u32>,
    ) -> Result<Vec<ThingTreeNode>, ThingError> {
        let max_depth = depth.unwrap_or(10);
        Ok(self.db.get_thing_tree(root_id, workspace_id, max_depth).await?)
    }

    // ──────────────────────────────────────────
    // Create
    // ──────────────────────────────────────────

    pub async fn create_thing(
        &self,
        req: &CreateThingRequest,
        workspace_id: Option<&str>,
    ) -> Result<ThingResponse, ThingError> {
        // Validate name (regression: the old device API rejected empty names)
        if req.name.trim().is_empty() {
            return Err(ThingError::Validation("name must not be empty".to_string()));
        }

        // Validate thing_type
        let thing_type = req
            .thing_type
            .as_deref()
            .unwrap_or("device")
            .parse::<ThingType>()
            .map_err(ThingError::ActionNotSupported)?;

        // Name conflict check within workspace (only if workspace provided)
        if let Some(ws) = workspace_id
            && let Some(_existing) = self.db.find_thing_row_by_name(ws, &req.name).await?
        {
            return Err(ThingError::NameConflict(req.name.clone()));
        }

        // E4a: validate driver options and decide the capability bootstrap
        // mode before inserting anything (invalid config must not create a
        // half-bound thing).
        let hook = self.declaration_hook.read().clone();
        let mut creation_mode = None;
        if let (Some(hook), Some(driver)) = (&hook, &req.driver_name) {
            creation_mode = Some(
                hook.prepare_creation(workspace_id.unwrap_or_default(), driver, req.driver_options.as_deref())
                    .await
                    .map_err(ThingError::Validation)?,
            );
        }

        let now = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let row = ThingRow {
            id: uuid::Uuid::new_v4().to_string(),
            name: req.name.clone(),
            display_name: None,
            thing_type: thing_type.to_string(),
            category: req.category.clone(),
            address: None,
            description: req.description.clone(),
            position: None,
            driver_name: req.driver_name.clone(),
            device_model: None,
            protocol_type: req.protocol_type.clone(),
            factory_name: None,
            linked_data: None,
            driver_options: req.driver_options.clone(),
            state: 0,
            parent_id: req.parent_id.clone(),
            organization_id: None,
            tenant_id: None,
            workspace_id: workspace_id.map(|s| s.to_string()),
            linked_gateway: None,
            fingerprint: None,
            template_id: req.template_id.clone(),
            ontology_summary: None,
            summary_status: None,
            created_at: now.clone(),
            updated_at: now,
        };

        let created = self.db.create_thing_row(&row).await?;
        if let Some(ref tid) = req.template_id {
            // Fixed-capability drivers declare their own capability set, so
            // template rows must not pollute it. Dynamic-capability drivers
            // use template rows as the bootstrap that `describe()` then
            // refines during materialization.
            let bootstrap = !matches!(creation_mode, Some(CreationMode::Declarative));
            if bootstrap {
                let _ = self.copy_template_props(&created.id, tid).await;
                let _ = self.copy_template_acts(&created.id, tid).await;
            }
        }
        if let (Some(hook), Some(_)) = (&hook, &req.driver_name)
            && let Err(e) = hook.materialize(workspace_id.unwrap_or_default(), &created.id).await
        {
            // No orphan devices: the row (and its template rows, via FK
            // cascade) is removed before surfacing the rejection, otherwise
            // retrying the same name fails with NameConflict.
            if let Err(cleanup) = self.db.delete_thing_row(&created.id).await {
                tracing::error!(
                    thing_id = %created.id,
                    error = %cleanup,
                    "failed to roll back thing after declaration materialization failure"
                );
            }
            return Err(ThingError::Validation(e));
        }
        Ok(Self::row_to_response(&created, vec![]))
    }

    /// 模板三段定义一次取回（properties/actions/device_info），避免动态列名（SqlSafeStr）。
    async fn template_parts(&self, tid: &str) -> Result<(Option<String>, Option<String>, Option<String>), sqlx::Error> {
        tinyiothub_storage::thing_template::template_parts(&self.pool, tid).await
    }

    /// 列 JSON 非空判定：空串/"[]"/"null" 视为无定义。（Fix A）
    /// pub(crate)：场景实例化器 extra_nodes 属性/命令拷贝复用同一路径。
    pub(crate) fn nonempty_json(j: &Option<String>) -> Option<String> {
        j.as_ref().and_then(|s| {
            let t = s.trim();
            if t.is_empty() || t == "[]" || t == "null" {
                None
            } else {
                Some(s.clone())
            }
        })
    }

    /// 场景包回退：device_info 内嵌场景 JSON 的指定段（properties/commands）。（Fix A）
    /// pub(crate)：场景实例化器 extra_nodes 复用。
    pub(crate) fn scene_section(device_info: &Option<String>, key: &str) -> Option<String> {
        let info = device_info.as_deref()?;
        let v: serde_json::Value = serde_json::from_str(info).ok()?;
        v.get(key).map(|s| s.to_string())
    }

    /// i18n 字段取值：字符串直接用；对象按 zh > en > 首值；缺失 None。（Fix A）
    fn i18n_pick(v: Option<&serde_json::Value>) -> Option<String> {
        let v = v?;
        if let Some(s) = v.as_str() {
            return Some(s.to_string());
        }
        let obj = v.as_object()?;
        obj.get("zh")
            .or_else(|| obj.get("en"))
            .or_else(|| obj.values().next())
            .and_then(|s| s.as_str())
            .map(|s| s.to_string())
    }

    /// 键兼容读取：snake_case 优先，camelCase 兜底。（Fix A）
    /// pub(crate)：场景实例化器 extra_nodes 复用。
    pub(crate) fn key<'a>(p: &'a serde_json::Value, snake: &str, camel: &str) -> Option<&'a serde_json::Value> {
        p.get(snake).or_else(|| p.get(camel))
    }

    async fn copy_template_props(&self, thing_id: &str, tid: &str) -> Result<(), sqlx::Error> {
        let (props_col, _, device_info) = self.template_parts(tid).await?;
        let json = Self::nonempty_json(&props_col).or_else(|| Self::scene_section(&device_info, "properties"));
        let Some(json) = json else {
            return Ok(());
        };
        // Inserts go through the storage layer (single source of SQL for
        // thing_properties — eng-review T9)
        let requests: Vec<CreateThingPropertyRequest> = serde_json::from_str::<Vec<serde_json::Value>>(&json)
            .unwrap_or_default()
            .into_iter()
            .map(|p| CreateThingPropertyRequest {
                thing_id: thing_id.to_string(),
                name: p["name"].as_str().unwrap_or("").to_string(),
                display_name: Self::i18n_pick(Self::key(&p, "display_name", "displayName")),
                description: Self::i18n_pick(p.get("description")),
                data_type: Some(
                    Self::key(&p, "data_type", "dataType")
                        .and_then(|v| v.as_str())
                        .unwrap_or("string")
                        .to_string(),
                ),
                unit: Self::key(&p, "unit", "unit")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                min_value: Self::key(&p, "min_value", "minValue").and_then(|v| v.as_f64()),
                max_value: Self::key(&p, "max_value", "maxValue").and_then(|v| v.as_f64()),
                default_value: Self::key(&p, "default_value", "defaultValue").map(|v| match v.as_str() {
                    Some(s) => s.to_string(),
                    None => v.to_string(),
                }),
                is_read_only: Some(
                    Self::key(&p, "is_read_only", "isReadOnly")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false) as i32,
                ),
                expression: None,
                source: None,
                refs: None,
            })
            .collect();
        let db = Db::new(self.pool.clone());
        db.create_thing_properties_batch(&requests).await?;
        Ok(())
    }

    async fn copy_template_acts(&self, thing_id: &str, tid: &str) -> Result<(), sqlx::Error> {
        // 场景包的命令定义在场景 JSON 的 commands 段（模板 actions 列为空）（Fix A）
        let (_, acts_col, device_info) = self.template_parts(tid).await?;
        let json = Self::nonempty_json(&acts_col).or_else(|| Self::scene_section(&device_info, "commands"));
        let Some(json) = json else {
            return Ok(());
        };
        let db = Db::new(self.pool.clone());
        for a in serde_json::from_str::<Vec<serde_json::Value>>(&json).unwrap_or_default() {
            let req = CreateThingCommandRequest {
                thing_id: thing_id.to_string(),
                name: a["name"].as_str().unwrap_or("").to_string(),
                display_name: Self::i18n_pick(Self::key(&a, "display_name", "displayName")),
                description: Self::i18n_pick(a.get("description")),
                parameters: a.get("parameters").map(|v| v.to_string()),
            };
            db.create_thing_command(&req).await?;
        }
        Ok(())
    }

    // ──────────────────────────────────────────
    // Update
    // ──────────────────────────────────────────

    pub async fn update_thing(
        &self,
        id: &str,
        req: &UpdateThingRequest,
        workspace_id: &str,
    ) -> Result<ThingResponse, ThingError> {
        // Verify exists in this workspace
        let existing = self
            .db
            .find_thing_by_id_scoped(id, workspace_id)
            .await?
            .ok_or_else(|| ThingError::NotFound(id.to_string()))?;

        // If name change: check conflict in same workspace
        if let Some(ref new_name) = req.name
            && new_name != &existing.name
            && let Some(ref ws) = existing.workspace_id
            && let Some(_conflict) = self.db.find_thing_row_by_name(ws, new_name).await?
        {
            return Err(ThingError::NameConflict(new_name.clone()));
        }

        // Cycle check + update in ONE transaction (TOCTOU-safe — T11)
        let updated = match self.db.update_thing_guarded(id, req, workspace_id).await? {
            super::types::UpdateGuardedOutcome::Cycle => {
                return Err(ThingError::CycleDetected {
                    thing_id: id.to_string(),
                    parent_id: req.parent_id.clone().unwrap_or_default(),
                });
            }
            super::types::UpdateGuardedOutcome::Updated(row) => {
                row.ok_or_else(|| ThingError::NotFound(id.to_string()))?
            }
        };

        // Dirty the summary subtree when the name or parent changed — the
        // breadcrumb is part of the summary input, so every descendant's
        // summary is now stale (design 二·③; eng-review T5).
        let name_changed = req.name.as_ref().is_some_and(|n| n != &existing.name);
        let parent_changed = req.parent_id.is_some() && req.parent_id != existing.parent_id;
        if (name_changed || parent_changed)
            && let Err(e) = summary::mark_dirty_for_name_or_parent_change(&self.pool, id).await
        {
            tracing::warn!(?e, thing_id = %id, "Failed to mark summary dirty after rename/reparent");
        }

        let breadcrumb = self.db.get_thing_breadcrumb(id, 10).await.unwrap_or_default();

        Ok(Self::row_to_response(&updated, breadcrumb))
    }

    // ──────────────────────────────────────────
    // Delete
    // ──────────────────────────────────────────

    pub async fn delete_thing(&self, id: &str, workspace_id: &str) -> Result<(), ThingError> {
        // Check children first
        let children = self.db.count_thing_children(id).await?;
        if children > 0 {
            return Err(ThingError::HasChildren(children as usize));
        }

        let affected = self.db.delete_thing_scoped(id, workspace_id).await?;
        if affected == 0 {
            return Err(ThingError::NotFound(id.to_string()));
        }
        Ok(())
    }

    // ──────────────────────────────────────────
    // Resources
    // ──────────────────────────────────────────

    /// Detach a resource from a thing (set thing_id = NULL).
    pub async fn detach_resource(
        &self,
        thing_id: &str,
        resource_id: &str,
        workspace_id: &str,
    ) -> Result<(), ThingError> {
        let affected = self
            .db
            .detach_thing_resource(thing_id, resource_id, workspace_id)
            .await?;
        if affected == 0 {
            return Err(ThingError::NotFound(format!(
                "resource {} not found on thing {}",
                resource_id, thing_id
            )));
        }

        // Symmetric with attach: removing a document changes the summary
        // input, so the cached summary is now stale (eng-review T5).
        if let Err(e) = summary::mark_dirty_for_resource_change(&self.pool, thing_id).await {
            tracing::warn!(?e, thing_id = %thing_id, "Failed to mark summary dirty after resource detach");
        }

        Ok(())
    }

    pub async fn attach_resource(
        &self,
        thing_id: &str,
        resource_id: &str,
        workspace_id: &str,
    ) -> Result<(), ThingError> {
        // Verify thing exists in this workspace; the repo update also
        // requires the resource to belong to the same workspace (T1).
        self.db
            .find_thing_by_id_scoped(thing_id, workspace_id)
            .await?
            .ok_or_else(|| ThingError::NotFound(thing_id.to_string()))?;

        let affected = self
            .db
            .attach_thing_resource(thing_id, resource_id, workspace_id)
            .await?;
        if affected == 0 {
            return Err(ThingError::NotFound(format!("resource {} not found", resource_id)));
        }

        // Mark summary dirty so it will be recomputed on next read
        if let Err(e) = summary::mark_dirty_for_resource_change(&self.pool, thing_id).await {
            tracing::warn!(?e, thing_id = %thing_id, "Failed to mark summary dirty after resource attach");
        }

        Ok(())
    }

    pub async fn list_unassigned_resources(&self, workspace_id: &str) -> Result<Vec<ThingResource>, ThingError> {
        Ok(self.db.list_unassigned_thing_resources(workspace_id).await?)
    }

    // ──────────────────────────────────────────
    // Helpers
    // ──────────────────────────────────────────

    fn row_to_response(row: &ThingRow, breadcrumb: Vec<super::types::BreadcrumbNode>) -> ThingResponse {
        ThingResponse {
            id: row.id.clone(),
            workspace_id: row.workspace_id.clone(),
            name: row.name.clone(),
            display_name: row.display_name.clone(),
            category: row.category.clone(),
            thing_type: row.thing_type.clone(),
            parent_id: row.parent_id.clone(),
            template_id: row.template_id.clone(),
            state: row.state,
            status: None,
            online: None,
            health: None,
            driver_name: row.driver_name.clone(),
            protocol_type: row.protocol_type.clone(),
            address: row.address.clone(),
            ontology_summary: row.ontology_summary.clone(),
            summary_status: row.summary_status.clone(),
            knowledge_docs: None,
            tags: vec![],
            breadcrumb,
            created_at: row.created_at.clone(),
            updated_at: row.updated_at.clone(),
        }
    }

    /// Declared property names for a thing (E4b demand recording).
    ///
    /// Best-effort: a storage error yields an empty list — demand bookkeeping
    /// must never fail the read tool whose output is already built.
    /// Authoritative model-source kinds declared for one device: the active
    /// device declaration names the driver/version, and that driver's active
    /// manifest declares each source's data kind. `None` means the declaration
    /// chain is missing or unreadable, so callers must fail closed rather than
    /// infer a kind from the source name.
    pub async fn declared_source_data_kinds(
        &self,
        workspace_id: &str,
        thing_id: &str,
    ) -> Option<std::collections::BTreeMap<String, tinyiothub_core::media::DataKind>> {
        let device = self.db.find_device_declaration(workspace_id, thing_id).await.ok()??;
        let drivers = self.db.list_active_driver_declarations(workspace_id).await.ok()?;
        let driver = drivers.into_iter().find(|driver| {
            driver.driver_name == device.driver_name && driver.driver_version == device.driver_version
        })?;
        let manifest: tinyiothub_core::driver::manifest::DriverManifest =
            serde_json::from_str(&driver.manifest_json).ok()?;
        Some(
            manifest
                .sources
                .into_iter()
                .map(|source| (source.id, source.data_kind))
                .collect(),
        )
    }

    pub async fn load_property_names(&self, thing_id: &str) -> Vec<String> {
        match self.db.find_thing_properties_by_thing_id(thing_id).await {
            Ok(props) => props.into_iter().map(|p| p.name).collect(),
            Err(e) => {
                tracing::warn!(thing_id, error = %e, "failed to load declared property names for demand tracking");
                Vec::new()
            }
        }
    }

    /// Typed property models for the canonical read model.
    pub(crate) async fn load_property_models(
        &self,
        thing_id: &str,
    ) -> Vec<tinyiothub_core::models::thing_property::ThingProperty> {
        Db::new(self.pool.clone())
            .find_thing_properties_by_thing_id(thing_id)
            .await
            .unwrap_or_default()
    }

    /// Typed command/action models for the canonical read model.
    pub(crate) async fn load_command_models(
        &self,
        thing_id: &str,
    ) -> Vec<tinyiothub_core::models::thing_command::ThingCommand> {
        Db::new(self.pool.clone())
            .find_thing_commands_by_thing_id(thing_id)
            .await
            .unwrap_or_default()
    }

    /// Load properties from the storage layer (single source of SQL for
    /// thing_properties — eng-review T9). No template fallback: the blueprint
    /// model means a thing with no instances has no properties (D6).
    async fn load_properties(&self, thing_id: &str) -> Option<Vec<serde_json::Value>> {
        let db = Db::new(self.pool.clone());
        let props = db.find_thing_properties_by_thing_id(thing_id).await.ok()?;
        if props.is_empty() {
            return None;
        }
        // camelCase to match the existing profile API shape
        Some(
            props
                .into_iter()
                .map(|p| {
                    serde_json::json!({
                        "id": p.id,
                        "thingId": p.thing_id,
                        "name": p.name,
                        "displayName": p.display_name,
                        "description": p.description,
                        "dataType": p.data_type,
                        "unit": p.unit,
                        "minValue": p.min_value,
                        "maxValue": p.max_value,
                        "defaultValue": p.default_value,
                        "isReadOnly": p.is_read_only != 0,
                        // 派生三件套（终审 C-1：详情页派生徽标/表达式展开依赖
                        // 这些字段；缺了它们前端 derived 恒 false，展示链路是死路）
                        "source": p.source,
                        "expression": p.expression,
                        "refs": p.refs,
                        "createdAt": p.created_at,
                        "updatedAt": p.updated_at,
                    })
                })
                .collect(),
        )
    }

    /// Load recent events (repo query — T9), mapped to the frontend's
    /// ThingEvent shape. Level int → name per the 4-level enum.
    async fn load_recent_events(&self, thing_id: &str) -> Option<Vec<serde_json::Value>> {
        let rows = self.db.list_thing_recent_events(thing_id, 20).await.ok()?;
        if rows.is_empty() {
            return None;
        }
        Some(
            rows.into_iter()
                .map(|r| {
                    let level = match r.event_level {
                        5 => "critical",
                        4 => "error",
                        3 => "warning",
                        _ => "info",
                    };
                    let content = r.content.unwrap_or_default();
                    serde_json::json!({
                        "id": r.id,
                        "title": r.title.unwrap_or_default(),
                        "message": r.event_subtype.clone().unwrap_or_default(),
                        "level": level,
                        "eventType": r.event_type,
                        "createdAt": r.created_at,
                        "contentPreview": content.chars().take(100).collect::<String>(),
                    })
                })
                .collect(),
        )
    }

    /// Load actions from the storage layer (single source of SQL for
    /// thing_actions — eng-review T9).
    pub(crate) async fn load_actions(&self, thing_id: &str) -> Option<Vec<serde_json::Value>> {
        let db = Db::new(self.pool.clone());
        let cmds = db.find_thing_commands_by_thing_id(thing_id).await.ok()?;
        if cmds.is_empty() {
            return None;
        }
        Some(
            cmds.into_iter()
                .map(|c| {
                    serde_json::json!({
                        "id": c.id,
                        "thingId": c.thing_id,
                        "name": c.name,
                        "displayName": c.display_name,
                        "description": c.description,
                        "parameters": c.parameters,
                        "createdAt": c.created_at,
                    })
                })
                .collect(),
        )
    }

    async fn load_knowledge_docs(&self, thing_id: &str) -> Option<Vec<serde_json::Value>> {
        let rows = self.db.list_thing_knowledge_docs(thing_id, 10).await.ok()?;
        if rows.is_empty() {
            return None;
        }
        Some(
            rows.into_iter()
                .filter_map(|r| {
                    let has_file = !r.file_path.is_empty();
                    let mut v = serde_json::to_value(r).ok()?;
                    // Inline Markdown docs (A-scheme) have no file; only file
                    // resources get a download URL.
                    if has_file {
                        let id = v.get("id")?.as_str()?.to_string();
                        v.as_object_mut()?.insert(
                            "url".to_string(),
                            serde_json::json!(super::handler::resources::resource_file_url(&id)),
                        );
                    }
                    Some(v)
                })
                .collect(),
        )
    }
}

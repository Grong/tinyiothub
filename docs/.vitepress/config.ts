import { defineConfig } from 'vitepress'

export default defineConfig({
  title: "TinyIoTHub | 文档",
  description: "IoT agent harness — 给 AI 一副能安全操作物理世界的手",
  lang: 'zh-CN',
  appearance: 'dark',

  ignoreDeadLinks: true,
  srcExclude: ['superpowers/**', 'designs/**'],

  head: [
    ['link', { rel: 'icon', href: '/favicon.ico' }]
  ],

  themeConfig: {
    // Logo 链接到主站
    logoLink: 'https://tinyiothub.com',

    // 导航栏
    nav: [
      { text: '首页', link: '/' },
      { text: '快速开始', link: '/getting-started/' },
      { text: 'Harness', link: '/guide/harness' },
      { text: '用户指南', link: '/guide/' },
      { text: 'API', link: '/api/' },
      { text: '部署', link: '/deployment/docker' },
    ],

    // 侧边栏
    sidebar: {
      '/': [
        {
          text: '入门',
          items: [
            { text: '快速开始', link: '/getting-started/' },
            { text: '安装部署', link: '/getting-started/installation' },
            { text: '配置说明', link: '/getting-started/configuration' },
            { text: '架构总览', link: '/technical/architecture' },
          ]
        },
        {
          text: '使用',
          items: [
            { text: '用户指南', link: '/guide/' },
            { text: 'Harness 模型', link: '/guide/harness' },
            { text: 'AI 助手', link: '/guide/assistant' },
            { text: 'AI 工作纪实', link: '/guide/work-log' },
            { text: '编写 Skill', link: '/guide/skills' },
            { text: '物管理', link: '/guide/devices' },
            { text: '驱动管理', link: '/guide/drivers' },
            { text: '告警管理', link: '/guide/alarms' },
            { text: '用户与权限', link: '/guide/users' },
          ]
        },
        {
          text: '开发',
          items: [
            { text: 'REST API', link: '/api/' },
            { text: 'Harness API', link: '/api/harness' },
            { text: 'MCP Server', link: '/api/mcp' },
            { text: 'MQTT 协议', link: '/api/mqtt' },
            { text: '驱动开发', link: '/drivers/' },
          ]
        },
        {
          text: '技术文档',
          collapsed: true,
          items: [
            { text: '事件处理架构', link: '/technical/event-handler-architecture' },
            { text: '配置系统', link: '/technical/configuration/configuration-system' },
            { text: '告警模块概览', link: '/technical/alarm-module-overview' },
            { text: 'A2UI IoT Catalog', link: '/technical/iot-catalog' },
            { text: 'Docker 构建优化', link: '/technical/docker-build-optimization' },
            { text: 'Assistant Suppression', link: '/dev/assistant-suppression' },
          ]
        },
        {
          text: '部署',
          items: [
            { text: 'Docker 部署', link: '/deployment/docker' },
            { text: '单进程部署', link: '/deployment/single-process' },
            { text: '鸿蒙部署（实验性）', link: '/deployment/harmonyos' },
          ]
        },
        {
          text: '运行手册',
          collapsed: true,
          items: [
            { text: 'Harness 恢复', link: '/runbooks/harness-recovery' },
            { text: 'Harness 性能', link: '/runbooks/harness-performance' },
            { text: 'Harness Soak', link: '/runbooks/harness-soak' },
            { text: 'Runtime 灰度', link: '/runbooks/runtime-rollout' },
            { text: 'Assistant Suppression Runbook', link: '/runbooks/assistant-suppression' },
          ]
        },
        {
          text: '更多',
          collapsed: true,
          items: [
            { text: '博客：删掉 Workflow 引擎', link: '/blog/2026-11-14-why-i-deleted-my-workflow-engine' },
            { text: '设备事件上报契约', link: '/device-event-contract' },
          ]
        }
      ]
    },

    // 社交链接
    socialLinks: [
      { icon: 'github', link: 'https://github.com/Grong/tinyiothub' }
    ],

    // 页脚
    footer: {
      message: 'IoT agent harness — Rust · Lit 3 · MIT',
      copyright: 'MIT License © 2026 TinyIoTHub | <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" style="text-decoration: none;">粤ICP备2026029601号-2</a>'
    },

    // 搜索
    search: {
      provider: 'local'
    },

    // outline
    outline: 'deep'
  },

  vite: {
    resolve: {
      alias: {
        '@': '/src'
      }
    }
  }
})

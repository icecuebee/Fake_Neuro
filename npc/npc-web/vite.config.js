import { defineConfig } from 'vite';
import { localModels } from './scripts/model-files.mjs';
import { localLLM } from './local-llm.mjs';

import { playerLink } from './scripts/link-server.mjs';

export default defineConfig(({ mode }) => ({
  plugins: [localModels, ['npc-demo','npc-link','npc-joint'].includes(mode)
    ? playerLink({ demo: mode === 'npc-demo' }) : localLLM,
    mode === 'npc-joint' && localLLM],
  server: {
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '*.local.json', '**/*.local.json'] },
    watch: { ignored: ['**/*.local.json'] },
    port: 5178,
    // 端口被占就自动顺延，别让用户改配置
    strictPort: false,
    open: false, // 浏览器回归由 Playwright 自行开页
  },
  build: {
    target: 'es2022',
    rollupOptions: { input: { main: 'index.html', lounge: 'lounge.html' } },
    // VRM 模型 17MB，不要内联
    assetsInlineLimit: 0,
  },
}));

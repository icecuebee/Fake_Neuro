import {build} from 'vite';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from '@tailwindcss/vite';
import {resolve} from 'node:path';
const preview=process.argv.includes("--preview");
await build({define:{"import.meta.env.FULL_PREVIEW":JSON.stringify(preview)},assetsInclude:["**/*.fbx","**/*.glb","**/*.vrm"],configFile:false,root:resolve('handoff'),publicDir:resolve('public'),
 plugins:[react(),tailwindcss(),{name:"portable-mic",enforce:"pre",transform(code,id){
 if(!preview && (id.endsWith("/lib/mic.ts")||id.endsWith("/components/player-input.tsx")))
 return code.replaceAll("新大白","系统默认麦克风").replaceAll(String.raw`/新\s*大\s*白/.test`,"(()=>false)").replace("未找到系统默认麦克风，当前使用 ","当前使用 ").replace("自动选择 · 优先系统默认麦克风","系统默认麦克风");
 }}],resolve:{alias:{'@':resolve('src')}},
 build:{outDir:resolve(preview?"dist-preview":"dist-link"),emptyOutDir:true}});

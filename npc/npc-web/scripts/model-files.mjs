import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';

export const models = {
  A:'public/avatar.vrm',
  G:'../models/G.vrm', R:'../models/R.vrm',
  H:'../models/H.vrm', E:'../models/E.vrm',
};

// 只在本机开发时提供五个固定文件，路径不接受客户端输入。
export const localModels = {
  name:'local-avatar-samples',
  apply:'serve',
  configureServer(server) {
    server.middlewares.use((req,res,next)=>{
      const match=/^\/__sample\/([A-Z])\.vrm$/.exec(req.url);
      if(!match) return next();
      if(req.method!=='GET' || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
        || !Object.hasOwn(models,match[1])) {
        res.statusCode=404;res.end();return;
      }
      res.setHeader('Content-Type','model/gltf-binary');
      const file = createReadStream(resolve(server.config.root,models[match[1]]));
      file.on('error',()=>{res.statusCode=404;res.end();});
      res.on('close',()=>file.destroy());
      file.pipe(res);
    });
  }
};

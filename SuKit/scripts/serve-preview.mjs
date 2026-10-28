import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from './lib.mjs';
const base=await fs.realpath(path.join(root,'preview'));
const mime={'.html':'text/html; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.json':'application/json; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.txt':'text/plain; charset=utf-8','.log':'text/plain; charset=utf-8'};
http.createServer(async(req,res)=>{
 if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
 try{
  const pathname=decodeURIComponent(new URL(req.url??'/', 'http://localhost').pathname);
  const target=await fs.realpath(path.resolve(base,'.'+(pathname==='/'?'/index.html':pathname)));
  if(!target.startsWith(base+path.sep)){res.writeHead(403);res.end('Forbidden');return;}
  if(!(await fs.stat(target)).isFile())throw Error('Not a file');
  res.writeHead(200,{'Content-Type':mime[path.extname(target)]??'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
  res.end(req.method==='HEAD'?undefined:await fs.readFile(target));
 }catch{res.writeHead(404);res.end('Not found');}
}).listen(4173,'127.0.0.1',()=>console.log('Screenshot gallery and historical fixtures: http://127.0.0.1:4173 — live application: npm run dev. Ctrl+C to stop.'));

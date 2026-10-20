import http from 'node:http';import fs from 'node:fs/promises';import path from 'node:path';import {root} from './lib.mjs';
const file=await fs.readFile(path.join(root,'preview/index.html'));
http.createServer((req,res)=>{if(req.url!=='/'&&req.url!=='/index.html'){res.writeHead(404);res.end('Not found');return;}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(file);}).listen(4173,'127.0.0.1',()=>console.log('Offline preview: http://127.0.0.1:4173 — Ctrl+C to stop. This is a snapshot, not the development server.'));

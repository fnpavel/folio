'use strict';
// Folio's local file service. Node 18+; no npm dependencies, no external server.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = __dirname;
const FORMATS = { '.pdf':['pdf','application/pdf'], '.epub':['epub','application/epub+zip'],
  '.djvu':['djvu','image/vnd.djvu'], '.djv':['djvu','image/vnd.djvu'] };
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHA = /^[0-9a-f]{64}$/;
const SOURCE = new Set(['sourcePath','sourceHash','sourceSize','sourceMtimeNs','sourceStatus','sourceAvailable','shortcut']);
const MAX = 32 * 1024 * 1024;
class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
const invalid = (message,status=400) => { throw new ApiError(status,message); };
const exists = p => { try { fs.lstatSync(p); return true; } catch(e) { if(e.code==='ENOENT') return false; throw e; } };
const real = p => fs.realpathSync.native(p);
function inside(p,dir) { const r=path.relative(dir,p); return !path.isAbsolute(r) && r!=='..' && !r.startsWith('..'+path.sep); }
function unlink(p) { try { fs.unlinkSync(p); } catch(e) { if(e.code!=='ENOENT') throw e; } }
function readJSON(p,fallback=null) {
  try { return JSON.parse(fs.readFileSync(p,'utf8')); } catch(e) { if(e.code==='ENOENT') return fallback; throw e; }
}
function atomic(p, data) {
  fs.mkdirSync(path.dirname(p),{recursive:true});
  const temp=path.join(path.dirname(p),'.folio-'+crypto.randomBytes(12).toString('hex'));
  let fd;
  try {
    fd=fs.openSync(temp,'wx');
    fs.writeFileSync(fd,data); fs.fsyncSync(fd); fs.closeSync(fd); fd=undefined;
    fs.renameSync(temp,p);
  } finally { if(fd!==undefined) fs.closeSync(fd); unlink(temp); }
}
const atomicJSON=(p,v)=>atomic(p,JSON.stringify(v,null,2)+'\n');
const stat = p => { const s=fs.statSync(p,{bigint:true}); return {size:Number(s.size),mtime:s.mtimeNs.toString()}; };
const sameStat=(a,b)=>a.size===b.size&&a.mtime===b.mtime;
const format=p=>FORMATS[path.extname(p).toLowerCase()];
async function hashFile(p) {
  const h=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest('hex');
}
function cleanMeta(m) {
  if(!m||typeof m!=='object'||Array.isArray(m)||typeof m.id!=='string'||!ID.test(m.id)) invalid('Invalid book ID.');
  return Object.fromEntries(Object.entries(m).filter(([k])=>!SOURCE.has(k)&&!['file','__proto__','constructor','prototype'].includes(k)));
}
function sourceFile(value,data) {
  try {
    if(typeof value!=='string'||!path.isAbsolute(value)) throw Error('absolute path required');
    const p=real(value);
    if(!fs.statSync(p).isFile()||!format(p)||inside(p,data)) throw Error('unsupported');
    return p;
  } catch { invalid('Select an existing PDF, EPUB or DjVu outside library-data.'); }
}
function preview(value) {
  if(value==null) return null;
  if(typeof value!=='string'||value.length>6*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) invalid('Invalid or oversized cover preview.');
  const b=Buffer.from(value,'base64');
  if(b[0]!==255||b[1]!==216) invalid('Cover must be a JPEG preview.');
  return b;
}
function shortcutsName(target,id) {
  const stem=path.parse(target).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/^[ .]+|[ .]+$/g,'').slice(0,55)||'Book';
  return stem+' ['+id+']'+path.extname(target).toLowerCase();
}
function createShortcut(directory,target,id) {
  const name=shortcutsName(target,id);
  if(process.platform==='win32') {
    const link=path.join(directory,name+'.lnk');
    // Paths go through UTF-8 JSON on stdin, never interpolated into PowerShell code.
    const script="[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);"+
      "$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd()|ConvertFrom-Json;"+
      "$w=New-Object -ComObject WScript.Shell;$s=$w.CreateShortcut($p.link);"+
      "$s.TargetPath=$p.target;$s.WorkingDirectory=$p.directory;$s.Save()";
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      input:JSON.stringify({link,target,directory:path.dirname(target)}),encoding:'utf8',windowsHide:true,timeout:30000});
    if(result.error||result.status!==0||!exists(link)) invalid('Could not create Windows shortcut: '+(result.error?.message||result.stderr?.trim()||'Shell Link creation failed.'),500);
    return link;
  }
  const link=path.join(directory,name);
  if(exists(link)) { if(!fs.lstatSync(link).isSymbolicLink()) invalid('Shortcut destination is not a link.',409); unlink(link); }
  fs.symlinkSync(target,link,'file');
  return link;
}

class Library {
  constructor(root=ROOT,{shortcutFactory=createShortcut}={}) {
    this.root=real(root); this.data=path.join(this.root,'library-data');
    fs.mkdirSync(this.data,{recursive:true});
    if(real(this.data)!==this.data) throw Error('library-data must be a real folder inside Folio, not a symlink.');
    this.selected=new Map(); this.shortcutFactory=shortcutFactory; this.picking=false;
    for(const name of ['metadata','annotations','covers','shortcuts']) {
      const p=path.join(this.data,name); fs.mkdirSync(p,{recursive:true});
      if(real(p)!==p) throw Error('library-data/'+name+' must not be a symlink.');
    }
    this.pending=Promise.resolve();
  }
  mutate(job) {
    const operation=this.pending.then(job);
    this.pending=operation.catch(()=>{});
    return operation;
  }
  managed(...parts) {
    const p=path.join(this.data,...parts);
    if(!inside(p,this.data)) invalid('Unsafe application-data path.',500);
    let parent=path.dirname(p);
    while(!exists(parent)) parent=path.dirname(parent);
    if(!inside(real(parent),this.data)||exists(p)&&fs.lstatSync(p).isSymbolicLink()) invalid('Unsafe application-data path.',500);
    return p;
  }
  metaPath(id) { if(typeof id!=='string'||!ID.test(id)) invalid('Invalid book ID.'); return this.managed('metadata',id+'.json'); }
  record(id) { const m=readJSON(this.metaPath(id)); if(!m) invalid('Book is not in the library.',404); return m; }
  status(m) {
    if(!m.sourcePath||!m.sourceHash||!m.sourceMtimeNs) return 'unlinked';
    try {
      const p=sourceFile(m.sourcePath,this.data);
      const s=stat(p);
      return p===m.sourcePath&&s.size===m.sourceSize&&s.mtime===m.sourceMtimeNs?'available':'changed';
    } catch { return 'missing'; }
  }
  public(m) { const switchStatus=this.status(m); return {...m, sourceStatus:switchStatus,sourceAvailable:switchStatus==='available'}; }
  books() {
    const records=[];
    for(const entry of fs.readdirSync(this.managed('metadata'),{withFileTypes:true})) {
      if(!entry.isFile()||!entry.name.endsWith('.json')) continue;
      const m=readJSON(this.managed('metadata',entry.name));
      if(m) records.push(this.public(m));
    }
    return records;
  }
  getBookFile(id) {
    const m=this.record(id);
    if(this.status(m)!=='available') invalid('Original file is missing, unlinked or changed. Use Relink original in book details.',409);
    const p=sourceFile(m.sourcePath,this.data);
    return [p,format(p)[1],{size:m.sourceSize,mtime:m.sourceMtimeNs}];
  }
  selections(paths,folder=null) {
    if(!Array.isArray(paths)) return [];
    const now=Date.now();
    for(const [token,selection] of this.selected) if(now-selection.time>86400000) this.selected.delete(token);
    const seen=new Set(), records=[];
    for(const value of paths) {
      let p,s;
      try { p=sourceFile(value,this.data); s=stat(p); } catch { continue; }
      const key=process.platform==='win32'?p.toLowerCase():p;
      if(seen.has(key)) continue;
      seen.add(key);
      const token=crypto.randomBytes(24).toString('base64url');
      const [fmt,mime]=format(p);
      const relative=folder?path.join(path.basename(folder)||'Books',path.relative(folder,value)).split(path.sep).join('/'):'';
      this.selected.set(token,{p,...s,time:now});
      records.push({token,name:path.basename(p),size:s.size,type:mime,format:fmt,webkitRelativePath:relative,sourcePath:p});
    }
    return records;
  }
  gatherFolder(folder) {
    const root=real(folder);
    if(!fs.statSync(root).isDirectory()||inside(root,this.data)) invalid('Select a folder outside library-data.');
    const paths=[], stack=[root];
    while(stack.length) {
      const dir=stack.pop();
      let children;
      try { children=fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)); }
      catch { continue; }
      for(const item of children) {
        if(item.name.startsWith('.')||item.name==='__MACOSX') continue;
        const p=path.join(dir,item.name);
        if(item.isDirectory()&&!item.isSymbolicLink()) {
          if(!inside(real(p),this.data)) stack.push(p);
        } else if(format(p)) paths.push(p);
      }
    }
    return this.selections(paths,root);
  }
  selectedFile(token) {
    const m=this.selected.get(token);
    if(!m||Date.now()-m.time>=86400000) invalid('File selection expired. Select the original again.',404);
    const p=sourceFile(m.p,this.data);
    if(!sameStat(stat(p),m)) invalid('Original changed during selection. Select it again.',409);
    return [p,format(p)[1],{size:m.size,mtime:m.mtime}];
  }
  linkedFields(id,p,digest,s) {
    const folder=this.managed('shortcuts');
    const link=this.shortcutFactory(folder,p,id);
    if(!inside(path.dirname(link),folder)) invalid('Could not create a safe shortcut.',500);
    return {sourcePath:p,sourceHash:digest,sourceSize:s.size,sourceMtimeNs:s.mtime,shortcut:'shortcuts/'+path.basename(link)};
  }
  removeShortcut(m) {
    if(typeof m.shortcut!=='string'||!m.shortcut.startsWith('shortcuts/')) return;
    const base=path.basename(m.shortcut);
    if(!base.includes(' ['+m.id+']')) return;
    unlink(path.join(this.managed('shortcuts'),base));
  }
  async add(meta,token,cover=null) {
    const book=cleanMeta(meta), where=this.metaPath(book.id);
    if(exists(where)) invalid('Book ID already exists.',409);
    const [p,,s]=this.selectedFile(token);
    if(book.size!==s.size||book.format!==format(p)[0]) invalid('Metadata does not match the original.',409);
    const digest=await hashFile(p);
    if(!sameStat(stat(p),s)) invalid('Original changed during import.',409);
    const image=preview(cover), fields=this.linkedFields(book.id,p,digest,s);
    const m={...book,...fields}, coverPath=this.managed('covers',book.id+'.jpg');
    try { if(image) atomic(coverPath,image); atomicJSON(where,m); }
    catch(e) { this.removeShortcut(m); unlink(coverPath); throw e; }
    this.selected.delete(token);
    return this.public(m);
  }
  async restore(meta,cover=null) {
    const book=cleanMeta(meta), where=this.metaPath(book.id);
    if(exists(where)) invalid('Book ID already exists.',409);
    const image=preview(cover);
    const digest=typeof meta.sourceHash==='string'&&SHA.test(meta.sourceHash)?meta.sourceHash:null;
    const p=typeof meta.sourcePath==='string'&&path.isAbsolute(meta.sourcePath)?meta.sourcePath:null;
    let fields={sourcePath:p,sourceHash:digest,sourceSize:book.size,sourceMtimeNs:null,shortcut:null};
    // Restore paths only if they match the exact hash of the original.
    if(p&&digest) try {
      const original=sourceFile(p,this.data), s=stat(original);
      if(s.size===book.size&&format(original)[0]===book.format&&await hashFile(original)===digest&&sameStat(stat(original),s)) fields=this.linkedFields(book.id,original,digest,s);
    } catch { /* metadata remains available until the original is linked */ }
    const m={...book,...fields}, coverPath=this.managed('covers',book.id+'.jpg');
    try { if(image) atomic(coverPath,image); atomicJSON(where,m); }
    catch(e) { this.removeShortcut(m); unlink(coverPath); throw e; }
    return this.public(m);
  }
  async relink(id,token) {
    const m=this.record(id), [p,,s]=this.selectedFile(token);
    if(format(p)[0]!==m.format||s.size!==m.size) invalid('Selected file has a different format or size.',409);
    const digest=await hashFile(p);
    if(!m.sourceHash||digest!==m.sourceHash||!sameStat(stat(p),s)) invalid('Selected file is not an exact match for the original book.',409);
    const updated={...m,...this.linkedFields(id,p,digest,s)};
    atomicJSON(this.metaPath(id),updated);
    if(updated.shortcut!==m.shortcut) this.removeShortcut(m);
    this.selected.delete(token);
    return this.public(updated);
  }
  async relinkFolder(folder) {
    const candidates=this.gatherFolder(folder), targets=new Map(), linked=[];
    for(const m of this.books()) if(!m.sourceAvailable&&m.sourceHash) {
      const key=m.format+':'+m.size;
      if(!targets.has(key)) targets.set(key,[]);
      targets.get(key).push(m);
    }
    for(const f of candidates) {
      const key=f.format+':'+f.size, targetsHere=targets.get(key);
      if(!targetsHere?.length) continue;
      try {
        const [p]=this.selectedFile(f.token), digest=await hashFile(p);
        for(const m of targetsHere.filter(m=>m.sourceHash===digest)) {
          try { linked.push(await this.relink(m.id,this.selections([p])[0].token)); targetsHere.splice(targetsHere.indexOf(m),1); }
          catch(e) { console.warn('Folio relink:',e.message); }
        }
      } catch {}
    }
    return {linked,remaining:this.books().filter(m=>!m.sourceAvailable).length};
  }
  update(meta) {
    const book=cleanMeta(meta), old=this.record(book.id);
    for(const k of ['format','size','fingerprint']) if(old[k]!==book[k]) invalid('A stored book identity cannot change.',409);
    const updated={...book,...Object.fromEntries([...SOURCE].filter(k=>Object.hasOwn(old,k)).map(k=>[k,old[k]]))};
    atomicJSON(this.metaPath(book.id),updated);
    return this.public(updated);
  }
  markFolder(id) { this.record(id); return this.managed('annotations',id); }
  marks(id) {
    const folder=this.markFolder(id);
    if(!exists(folder)) return [];
    return fs.readdirSync(folder,{withFileTypes:true}).filter(x=>x.isFile()&&/^\d+\.json$/.test(x.name))
      .map(x=>[Number(path.parse(x.name).name),readJSON(this.managed('annotations',id,x.name))]).sort((a,b)=>a[0]-b[0]);
  }
  putMarks(id,page,strokes) {
    const m=this.record(id);
    if(!Number.isInteger(page)||page<1||page>m.pages||!Array.isArray(strokes)) invalid('Invalid annotation page or strokes.');
    const p=this.managed('annotations',id,page+'.json');
    if(strokes.length) atomicJSON(p,strokes); else unlink(p);
  }
  markCounts() { return this.books().map(m=>[m.id,this.marks(m.id).length]); }
  delete(id) {
    const m=this.record(id), folder=this.markFolder(id);
    if(exists(folder)) {
      for(const item of fs.readdirSync(folder,{withFileTypes:true})) if(item.name.endsWith('.json')&&(item.isFile()||item.isSymbolicLink())) unlink(path.join(folder,item.name));
      if(!fs.readdirSync(folder).length) fs.rmdirSync(folder);
    }
    unlink(this.managed('covers',id+'.jpg'));
    this.removeShortcut(m);
    unlink(this.metaPath(id));
  }
  settings() { return readJSON(this.managed('settings.json'),{}); }
  setSetting(key,value) {
    if(typeof key!=='string'||!key.startsWith('folio.')||key.length>200||typeof value!=='string') invalid('Invalid setting.');
    atomicJSON(this.managed('settings.json'),{...this.settings(),[key]:value});
  }
  storageInfo() {
    let bytes=0;
    const walk=dir=>{ for(const e of fs.readdirSync(dir,{withFileTypes:true})) {
      const p=path.join(dir,e.name);
      if(e.isDirectory()) walk(p); else if(e.isFile()) bytes+=fs.statSync(p).size;
    }};
    for(const name of ['metadata','annotations','covers','shortcuts']) walk(this.managed(name));
    const p=this.managed('settings.json'); if(exists(p)) bytes+=fs.statSync(p).size;
    return {path:this.data,bytes};
  }
}

// Windows native pickers return absolute paths. A browser File object cannot.
function pickNative(kind) {
  if(!['files','folder','one'].includes(kind)) return Promise.reject(new ApiError(400,'Invalid picker mode.'));
  if(process.platform!=='win32') return Promise.reject(new ApiError(501,'The native picker is currently available on Windows.'));
  const script = [
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$form=New-Object System.Windows.Forms.Form;$form.TopMost=$true;$form.ShowInTaskbar=$false;$form.Opacity=0;$form.Show()",
    "try {$kind=([Console]::In.ReadToEnd()).Trim();",
    "if($kind -eq 'folder') {$dialog=New-Object System.Windows.Forms.FolderBrowserDialog;$dialog.Description='Choose the folder containing your original books';$dialog.ShowNewFolderButton=$false;",
    "if($dialog.ShowDialog($form) -eq 'OK') {ConvertTo-Json -Compress -InputObject @($dialog.SelectedPath)} else {'[]'}}",
    "else {$dialog=New-Object System.Windows.Forms.OpenFileDialog;$dialog.Title='Choose original books';$dialog.Filter='Books (*.pdf;*.epub;*.djvu;*.djv)|*.pdf;*.epub;*.djvu;*.djv';$dialog.Multiselect=($kind -eq 'files');$dialog.CheckFileExists=$true;",
    "if($dialog.ShowDialog($form) -eq 'OK') {ConvertTo-Json -Compress -InputObject @($dialog.FileNames)} else {'[]'}}",
    "} finally {$form.Dispose()}"
  ].join('\n');
  return new Promise((resolve,reject)=>{
    const p=spawn('powershell.exe',['-NoProfile','-STA','-Command',script],{windowsHide:true});
    let out='',err='';
    p.stdout.setEncoding('utf8').on('data',data=>out+=data);
    p.stderr.setEncoding('utf8').on('data',data=>err+=data);
    p.stdin.on('error',()=>{}); p.stdin.end(kind);
    p.on('error',reject);
    p.on('close',code=>{
      if(code!==0) return reject(new ApiError(500,'Could not open native picker: '+err));
      try { const result=JSON.parse(out.trim()); resolve(Array.isArray(result)?result:[result]); }
      catch { reject(new ApiError(500,'Native picker did not return a valid selection.')); }
    });
  });
}
function reveal(p,select=false) {
  const args=process.platform==='win32'?['explorer.exe',select?['/select,'+p]:[p]]:
    process.platform==='darwin'?['open',select?['-R',p]:[p]]:['xdg-open',[select?path.dirname(p):p]];
  const processRef=spawn(args[0],args[1],{detached:true,stdio:'ignore'});
  processRef.on('error',e=>console.error('Could not open Explorer:',e.message));
  processRef.unref();
}

function json(res,status,value) {
  const b=Buffer.from(JSON.stringify(value),'utf8');
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':b.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(b);
}
async function body(req) {
  if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') invalid('Expected JSON.',415);
  const len=Number(req.headers['content-length']);
  if(!Number.isFinite(len)||len<0||len>MAX) invalid('Invalid or oversized request.');
  const chunks=[]; let n=0;
  for await(const c of req) { n+=c.length;if(n>MAX) invalid('Oversized request.');chunks.push(c); }
  try {
    const p=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!p||typeof p!=='object'||Array.isArray(p)) throw Error();
    return p;
  } catch { invalid('Invalid JSON.'); }
}
const MIME={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json',
  '.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
  '.svg':'image/svg+xml','.wasm':'application/wasm'};
async function stream(req,res,p,mime,expected=null) {
  let file;
  try { file=await fsp.open(p,'r'); }
  catch { invalid('Requested file is not available.',404); }
  try {
    const s=await file.stat({bigint:true}), size=Number(s.size);
    if(expected&&!sameStat({size,mtime:s.mtimeNs.toString()},expected)) invalid('Original changed while being opened.',409);
    res.writeHead(200,{'Content-Type':mime,'Content-Length':size,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    if(req.method==='HEAD') {res.end();await file.close();return;}
    const read=file.createReadStream();
    read.on('error',()=>res.destroy()); res.on('close',()=>read.destroy());
    read.pipe(res); file=null; // stream owns handle
  } finally { if(file) await file.close().catch(()=>{}); }
}
function authorize(req,server,url) {
  const host='127.0.0.1:'+server.address().port, origin='http://'+host;
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin||
     ![undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])) invalid('Use the Folio localhost URL; cross-origin requests are refused.',403);
  if(url.startsWith('/api/')&&url!=='/api/session'&&req.headers['x-folio-token']!==server.token) invalid('Invalid local session; reload Folio.',403);
}
function createServer(lib,{picker=pickNative}={}) {
  const server=http.createServer(async(req,res)=>{
    try {
      const url=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
      authorize(req,server,url);
      if(!url.startsWith('/api/')) {
        if(!['GET','HEAD'].includes(req.method)) invalid('Method not allowed.',405);
        const rel=url.replace(/^\/+/,'')||'index.html', parts=rel.split('/');
        const allowed=new Set(['js','css','vendor','assets','fonts','icons','tests']);
        if(parts.includes('..')||rel.includes('\\')||rel.includes(':')||
          !allowed.has(parts[0])&&!['index.html','manifest.webmanifest','sw.js'].includes(rel)) invalid('Not found.',404);
        let target;
        try { target=real(path.join(lib.root,rel)); } catch { invalid('Not found.',404); }
        if(!inside(target,lib.root)||inside(target,lib.data)||allowed.has(parts[0])&&!inside(target,path.join(lib.root,parts[0]))||
          !fs.statSync(target).isFile()||format(target)) invalid('Not found.',404);
        return await stream(req,res,target,MIME[path.extname(target).toLowerCase()]||'application/octet-stream');
      }
      if(req.method==='GET') {
        if(url==='/api/session') return json(res,200,{token:server.token,settings:lib.settings(),storage:lib.storageInfo()});
        if(url==='/api/books') return json(res,200,lib.books());
        if(url==='/api/mark-counts') return json(res,200,lib.markCounts());
        if(url==='/api/storage') return json(res,200,lib.storageInfo());
        let match=url.match(/^\/api\/selection\/([A-Za-z0-9_-]+)\/file$/);
        if(match) return await stream(req,res,...lib.selectedFile(match[1]));
        match=url.match(/^\/api\/books\/([A-Za-z0-9_-]+)\/(file|cover|marks)$/);
        if(match) {
          const [,id,op]=match;
          if(op==='file') return await stream(req,res,...lib.getBookFile(id));
          if(op==='marks') return json(res,200,lib.marks(id));
          lib.record(id); return await stream(req,res,lib.managed('covers',id+'.jpg'),'image/jpeg');
        }
      }
      if(req.method==='POST') {
        const data=await body(req);
        if(url==='/api/pick'||url==='/api/relink-folder') {
          if(lib.picking) invalid('A file picker is already open.',409);
          try {
            lib.picking=true;
            const kind=url==='/api/relink-folder'?'folder':data.kind;
            if(!['files','folder','one'].includes(kind)) invalid('Invalid picker mode.');
            const picked=await picker(kind);
            if(url==='/api/relink-folder') return json(res,200,picked.length?await lib.mutate(()=>lib.relinkFolder(picked[0])):{linked:[],cancelled:true});
            return json(res,200,kind==='folder'&&picked.length?lib.gatherFolder(picked[0]):lib.selections(picked));
          } finally {lib.picking=false;}
        }
        const result=await lib.mutate(async()=>{
          if(url==='/api/books') return lib.add(data.meta,data.token,data.cover);
          if(url==='/api/restore') return lib.restore(data.meta,data.cover);
          if(url==='/api/update') return lib.update(data.meta);
          if(url==='/api/update-many') { for(const m of data.books||[]) lib.update(m);return {ok:true}; }
          if(url==='/api/settings') { lib.setSetting(data.key,data.value);return {ok:true}; }
          if(url==='/api/open-data') { reveal(lib.data);return {ok:true}; }
          const match=url.match(/^\/api\/books\/([A-Za-z0-9_-]+)\/(marks|delete|relink|reveal)$/);
          if(match) {
            const [,id,op]=match;
            if(op==='marks') lib.putMarks(id,data.page,data.strokes);
            else if(op==='delete') lib.delete(id);
            else if(op==='relink') return lib.relink(id,data.token);
            else reveal(lib.getBookFile(id)[0],true);
            return {ok:true};
          }
          invalid('Not found.',404);
        });
        return json(res,200,result);
      }
      invalid('Not found.',404);
    } catch(e) {
      if(res.headersSent) return res.destroy();
      if(!(e instanceof ApiError)) console.error('Local Folio error:',e.message);
      json(res,e.status||500,{error:e.message||'Local file service error.'});
    }
  });
  server.token=crypto.randomBytes(32).toString('base64url');
  return server;
}
function lockData(data) {
  const p=path.join(data,'.lock');
  for(let attempts=0;attempts<2;attempts++) {
    try { fs.writeFileSync(p,String(process.pid),{flag:'wx'}); return ()=>{ if(fs.readFileSync(p,'utf8')===String(process.pid)) unlink(p); }; }
    catch(e) {
      if(e.code!=='EEXIST') throw e;
      const pid=Number(fs.readFileSync(p,'utf8'));
      if(!pid||!Number.isInteger(pid)) throw Error('Folio already has a library lock. Close all Folio servers before removing library-data/.lock.');
      try { process.kill(pid,0); } catch(e) { if(e.code==='ESRCH') {unlink(p);continue;} }
      throw Error('Folio is already using this library-data folder.');
    }
  }
  throw Error('Could not lock library-data.');
}
function main() {
  const portIndex=process.argv.indexOf('--port'), port=portIndex>=0?Number(process.argv[portIndex+1]):8765;
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid port.');
  const lib=new Library(), release=lockData(lib.data), server=createServer(lib);
  let done=false;
  const cleanup=()=>{ if(!done){done=true;try{release();}catch{}} };
  process.on('exit',cleanup);
  for(const sig of ['SIGINT','SIGTERM']) process.on(sig,()=>server.close(()=>{cleanup();process.exit(0);}));
  server.on('error',e=>{console.error('Cannot start Folio:',e.message);cleanup();process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+port;
    console.log('Folio ready:',url,'\nLibrary:',lib.data,'\nKeep this window open. Ctrl+C stops Folio.');
    if(!process.argv.includes('--no-browser')) {
      if(process.platform==='win32') {
        // The only URL supplied is our fixed loopback address.
        const p=spawn('cmd.exe',['/d','/c','start','',url],{windowsHide:true,stdio:'ignore'});p.on('error',()=>{});
      } else reveal(url);
    }
  });
}
module.exports={Library,createServer,createShortcut,ApiError,hashFile,FORMATS};
if(require.main===module) main();

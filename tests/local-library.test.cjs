'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {Readable,Writable}=require('node:stream');
const {Library,createServer,FORMATS}=require('../folio-local.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'folio-folder-'));
  t.after(()=>{
    const actual=fs.realpathSync.native(root), parent=fs.realpathSync.native(os.tmpdir());
    assert.equal(path.dirname(actual),parent); assert.match(path.basename(actual),/^folio-folder-/);
    fs.rmSync(actual,{recursive:true,force:true});
  });
  const app=path.join(root,'Folio'), originals=path.join(root,'My books');
  fs.mkdirSync(app);fs.mkdirSync(path.join(originals,'Section'),{recursive:true});
  const book=path.join(originals,'Section','Livro de João.pdf');
  fs.writeFileSync(book,'%PDF-1.5\nsynthetic book bytes');
  const lib=new Library(app);
  const meta=(p,id='b1')=>({id,title:path.parse(p).name,author:'',fileName:path.basename(p),
    size:fs.statSync(p).size,format:FORMATS[path.extname(p).toLowerCase()][0],pages:7,aspect:.7,fingerprint:id,bookmarks:[],spread:0});
  const link=async(p,id='b1')=>lib.add(meta(p,id),lib.selections([p])[0].token);
  return {root,app,originals,book,lib,meta,link};
}

test('original remains untouched; real shortcut and durable metadata/marks',async t=>{
  const {book,lib,app,link}=fixture(t), before=fs.readFileSync(book);
  const m=await link(book), shortcut=path.join(lib.data,m.shortcut);
  assert.equal(m.sourcePath,fs.realpathSync.native(book));
  assert.equal(m.sourceAvailable,true);
  if(process.platform==='win32') {
    assert.equal(path.extname(shortcut),'.lnk');
    assert.deepEqual(fs.readFileSync(shortcut).subarray(0,4),Buffer.from([76,0,0,0]));
    const script="[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+
      "$p=[Console]::In.ReadToEnd()|ConvertFrom-Json;$s=New-Object -ComObject WScript.Shell;($s.CreateShortcut($p.link)).TargetPath";
    const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      input:JSON.stringify({link:shortcut}),encoding:'utf8',windowsHide:true});
    assert.equal(r.status,0,r.stderr);
    assert.equal(r.stdout.trim().toLowerCase(),m.sourcePath.toLowerCase());
  } else assert.equal(fs.realpathSync(shortcut),fs.realpathSync(book));
  assert.equal(lib.getBookFile(m.id)[0],m.sourcePath);
  assert.equal(fs.readdirSync(path.join(lib.data,'metadata')).length,1);
  // Data directory contains no PDF/EPUB/DjVu originals (links don't count).
  const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[e]);
  assert.equal(walk(lib.data).filter(e=>e.isFile()&&FORMATS[path.extname(e.name).toLowerCase()]).length,0);
  lib.putMarks(m.id,2,[{tool:'pen',pts:[.1,.2,.3,.4]}]);
  lib.update({...m,bookmarks:[2],spread:2});
  lib.setSetting('folio.theme','dark');
  const reopened=new Library(app);
  assert.deepEqual(reopened.books()[0].bookmarks,[2]);
  assert.deepEqual(reopened.marks(m.id),[[2,[{tool:'pen',pts:[.1,.2,.3,.4]}]]]);
  assert.equal(reopened.settings()['folio.theme'],'dark');
  reopened.delete(m.id);
  assert.deepEqual(fs.readFileSync(book),before);
  assert.equal(fs.existsSync(shortcut),false);
  assert.deepEqual(reopened.books(),[]);
});

test('move, wrong-file rejection, bulk relink, and changed-file detection',async t=>{
  const {book,lib,originals,link}=fixture(t), before=fs.readFileSync(book);
  const m=await link(book);
  lib.putMarks(m.id,3,[{tool:'pen'}]);
  const moved=path.join(originals,'Renamed.pdf');fs.renameSync(book,moved);
  assert.equal(lib.books()[0].sourceAvailable,false);
  assert.throws(()=>lib.getBookFile(m.id),/Original file/);
  const wrong=path.join(originals,'Wrong.pdf');fs.writeFileSync(wrong,Buffer.alloc(before.length,120));
  await assert.rejects(lib.relink(m.id,lib.selections([wrong])[0].token),/not an exact match/);
  const result=await lib.relinkFolder(originals);
  assert.equal(result.linked.length,1);
  assert.equal(lib.getBookFile(m.id)[0],fs.realpathSync.native(moved));
  assert.equal(fs.existsSync(path.join(lib.data,m.shortcut)),false);
  assert.equal(fs.existsSync(path.join(lib.data,result.linked[0].shortcut)),true);
  assert.deepEqual(lib.marks(m.id),[[3,[{tool:'pen'}]]]);
  fs.appendFileSync(moved,'changed');
  assert.throws(()=>lib.getBookFile(m.id),/Original file/);
});

test('recursive mixed-format folder and metadata-only restore',async t=>{
  const {root,book,lib,originals,meta}=fixture(t);
  const epub=path.join(originals,'Book.epub'),djvu=path.join(originals,'Section','Scan.DJV');
  fs.writeFileSync(epub,'EPUB');fs.writeFileSync(djvu,'DJVU');fs.writeFileSync(path.join(originals,'ignored.txt'),'ignore');
  const found=lib.gatherFolder(originals);
  assert.deepEqual(new Set(found.map(x=>x.format)),new Set(['pdf','epub','djvu']));
  assert.ok(found.some(x=>x.webkitRelativePath==='My books/Section/Livro de João.pdf'));
  for(const [i,f] of found.entries()) await lib.add(meta(f.sourcePath,'b'+i),f.token);
  assert.equal(lib.books().length,3);
  const m=lib.books()[0], other=path.join(root,'Another Folio');fs.mkdirSync(other);
  const target=new Library(other);
  assert.equal((await target.restore(m)).sourceAvailable,true);
  await target.restore({...m,id:'old',sourcePath:null});
  assert.equal(target.record('old').sourcePath,null);
  assert.equal((await target.relinkFolder(originals)).linked.length,1);
  assert.equal(target.getBookFile('old')[0],m.sourcePath);
  const updated=lib.update({...m,sourcePath:path.join(root,'unrelated.pdf')});
  assert.equal(updated.sourcePath,m.sourcePath);
});

// Exercise the real HTTP handler through streams. This also works in test
// sandboxes that prevent connecting even to a loopback server.
function invoke(server,method,url,{data,token,otherOrigin}={}) {
  const b=data===undefined?Buffer.alloc(0):Buffer.from(JSON.stringify(data));
  const req=Readable.from(b.length?[b]:[]);
  Object.assign(req,{method,url,headers:{host:'127.0.0.1:8765',...(token?{'x-folio-token':token}:{}),
    ...(otherOrigin?{origin:otherOrigin}:{}),...(data!==undefined?{'content-type':'application/json','content-length':String(b.length)}:{})}});
  return new Promise((resolve,reject)=>{
    const chunks=[];
    const res=new Writable({write(chunk,encoding,callback){chunks.push(Buffer.from(chunk));callback();}});
    res.writeHead=(status,headers)=>{res.statusCode=status;res.headers=headers;res.headersSent=true;return res;};
    res.on('finish',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    res.on('error',reject);
    server.emit('request',req,res);
  });
}
test('HTTP handler authenticates; streams originals no-store; blocks data paths',async t=>{
  const {book,lib,app,meta}=fixture(t);
  fs.writeFileSync(path.join(app,'index.html'),'Folio');
  const server=createServer(lib,{picker:async()=>[book]});
  server.address=()=>({port:8765});
  const request=(url,options={})=>invoke(server,options.method||'GET',url,options);
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/api/books')).status,403);
  assert.equal((await request('/api/session',{otherOrigin:'https://untrusted.invalid'})).status,403);
  const {token}=JSON.parse((await request('/api/session')).body);
  const [f]=JSON.parse((await request('/api/pick',{method:'POST',data:{kind:'files'},token})).body);
  const stream=await request('/api/selection/'+f.token+'/file',{token});
  assert.equal(stream.headers['Cache-Control'],'no-store');
  assert.deepEqual(stream.body,fs.readFileSync(book));
  assert.equal((await request('/api/books',{method:'POST',data:{meta:meta(book),token:f.token},token})).status,200);
  const original=await request('/api/books/b1/file',{token});
  assert.deepEqual(original.body,fs.readFileSync(book));
  assert.equal((await request('/library-data/metadata/b1.json')).status,404);
  assert.equal((await request('/js/../library-data/metadata/b1.json')).status,404);
});
module.exports={invoke};

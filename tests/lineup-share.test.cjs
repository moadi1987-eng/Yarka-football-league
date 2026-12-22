const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

let browser, page;
const errors = [];
const launch = () => page.getByRole('button',{ name:'שיתוף תמונת הקבוצות' });
const close = () => page.getByRole('button',{ name:'סגירת התצוגה המקדימה' });
const send = () => page.getByRole('button',{ name:'שיתוף התמונה' });
const download = () => page.getByRole('link',{ name:'הורדת התמונה' });
const preview = () => page.locator('.yls-dialog img');
const ready = async () => {
  await launch().click();
  await download().waitFor();
  await page.waitForFunction(() => document.querySelector('.yls-dialog img')?.naturalWidth===500);
};

before(async () => {
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  page=await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(2800);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.abort());
  const style=fs.readFileSync('index.html','utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  await page.setContent('<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">'+style+
    '<main class="yfm-card"><section class="yfm-team-share"></section></main></html>');
  for(const lib of ['react','react-dom']){
    await page.addScriptTag({path:path.join(path.dirname(require.resolve(lib)),'umd',lib+'.production.min.js')});
  }
  for (const file of ['match-ui.css','lineup-share.css']) await page.addStyleTag({ path:path.resolve(file) });
  await page.addScriptTag({path:path.resolve('lineup-share.js')});
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=500; canvas.height=870;
    window.sample=await new Promise(resolve=>canvas.toBlob(resolve));
    const root=ReactDOM.createRoot(document.querySelector('main section'));
    const revoke=URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL=url=>{revoked.push(url);revoke(url);};
    window.draw=poster=>ReactDOM.flushSync(()=>root.render(
      poster ? React.createElement(LeagueLineupShare,{poster}) : null));
    window.init=()=>{
      draw(null);
      window.outgoing=[];window.renders=[];window.revoked=[];
      window.render=async()=>sample;
      window.LeagueLineupPoster={render:poster=>{renders.push(poster);return render(poster);}};
      Object.defineProperty(navigator,'canShare',{configurable:true,value:undefined});
      Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
      window.poster={draft:true,date:'2026-12-23',teams:[{name:'קבוצה א׳'}]};
      draw(poster);
    };
    window.nativeShare=()=>{
      Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files[0] instanceof File});
      Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{
        const file=data.files[0];
        outgoing.push({keys:Object.keys(data),name:file.name,type:file.type,size:file.size,
          clicked:navigator.userActivation.isActive});
        if(window.failure)throw new DOMException('hidden error',failure);
      }});
    };
  });
});
beforeEach(async()=>{
  await page.setViewportSize({width:360,height:740});
  await page.evaluate(()=>{window.failure='';init();});
});
after(async()=>{await browser?.close();assert.deepEqual(errors,[]);});

test('render is opt-in, native sharing requires a second click, and the only payload is the PNG',async()=>{
  await page.evaluate(()=>nativeShare());
  assert.equal(await page.evaluate(()=>renders.length),0);
  await ready();
  assert.deepEqual(await page.evaluate(()=>outgoing),[]);
  const url=await preview().getAttribute('src');
  await page.evaluate(()=>draw(structuredClone(poster)));
  assert.equal(await page.evaluate(()=>renders.length),1);
  assert.equal(await preview().getAttribute('src'),url);
  await send().click();
  const [share]=await page.evaluate(()=>outgoing);
  assert.deepEqual(share.keys,['files']);
  assert.equal(share.clicked,true);
  assert.equal(share.type,'image/png');
  assert.equal(share.size,await page.evaluate(()=>sample.size));
  assert.match(share.name,/draft/);
  await close().click();
  await launch().waitFor();
  assert.deepEqual(await page.evaluate(()=>revoked),[url]);
});

test('download works without file sharing and matches the original PNG bytes',async()=>{
  await page.evaluate(()=>draw({...poster,draft:false}));
  await ready();
  assert.equal(await send().count(),0);
  assert.match(await page.locator('.yls-dialog').innerText(),/וואטסאפ/);
  const [file]=await Promise.all([page.waitForEvent('download'),download().click()]);
  assert.match(file.suggestedFilename(),/2026-12-23\.png$/);
  assert.doesNotMatch(file.suggestedFilename(),/draft/);
  assert.deepEqual(fs.readFileSync(await file.path()),Buffer.from(await page.evaluate(
    async()=>Array.from(new Uint8Array(await sample.arrayBuffer())))));
});

test('lack of file support keeps the download even if the capability check throws',async()=>{
  await page.evaluate(()=>{
    nativeShare();
    Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>{throw Error('blocked')}});
  });
  await ready();
  assert.equal(await send().count(),0);
  assert.ok(await download().isVisible());
  assert.equal(await page.evaluate(()=>outgoing.length),0);
});

test('cancel and permission failures do not leave the share control stuck or hide the fallback', async()=>{
  await page.evaluate(()=>{nativeShare();window.failure='AbortError'});
  await ready();await send().click();
  assert.equal(await page.getByRole('alert').count(),0);
  assert.equal(await send().isEnabled(),true);
  await page.evaluate(()=>window.failure='NotAllowedError');
  await send().click();
  await page.getByRole('alert').waitFor();
  assert.doesNotMatch(await page.getByRole('alert').innerText(),/hidden/);
  assert.ok(await download().isVisible());
  assert.ok(await send().isEnabled());
});

test('a failed render is retryable, a stale pending render cannot populate a newer preview',async()=>{
  await page.evaluate(()=>window.render=()=>new Promise(resolve=>{window.complete=resolve}));
  await launch().click();await page.waitForFunction(()=>!!window.complete);
  await page.evaluate(()=>{
    draw({...poster,date:'2026-12-26'});
    window.render=async()=>{throw new Error('hidden')};
  });
  await launch().click();
  await page.getByRole('alert').waitFor();
  await page.evaluate(()=>{complete(sample);window.render=async()=>sample;});
  assert.equal(await download().count(),0);
  assert.doesNotMatch(await page.getByRole('alert').innerText(),/hidden/);
  await page.getByRole('button',{name:'ניסיון נוסף'}).click();
  await download().waitFor();
  assert.match(await download().getAttribute('download'),/2026-12-26/);
  const url=await preview().getAttribute('src');
  await page.evaluate(()=>draw({...poster,draft:false}));
  assert.equal(await download().count(),0);
  assert.deepEqual(await page.evaluate(()=>revoked),[url]);
});

test('a nested preview fits phones and desktop, Escape returns to the still-open draw',async()=>{
  await page.evaluate(()=>{
    draw(null);
    const outer=document.createElement('dialog');
    outer.id='outer';outer.className='yfm-dialog';
    document.body.append(outer);outer.append(document.querySelector('main'));
    outer.showModal();
    nativeShare();draw(poster);
  });
  await ready();
  for(const [width,height] of [[320,570],[360,680],[720,330],[1000,820]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>{
      const dialog=document.querySelector('.yls-dialog');
      return dialog.scrollWidth<=dialog.clientWidth+1 && dialog.scrollHeight<=dialog.clientHeight+1 &&
        dialog.offsetWidth<=innerWidth && dialog.offsetHeight<=innerHeight &&
        [...dialog.querySelectorAll('button,a')].every(el=>el.scrollWidth<=el.clientWidth+1);
    }));
  }
  await page.keyboard.press('Escape');
  await launch().waitFor();
  assert.equal(await page.locator('.yls-dialog').count(),0);
  assert.equal(await page.locator('#outer[open]').count(),1);
  assert.ok(await launch().evaluate(el=>el===document.activeElement));
});

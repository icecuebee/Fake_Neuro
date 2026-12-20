// Only synthetic devices. Never ask for access to the developer's real camera.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { graphicsArgs } from './graphics-args.mjs';

const host = 'http://127.0.0.1:4180';
const npc = 'http://127.0.0.1:5178';
const browser = await chromium.launch({args: [...graphicsArgs,
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']});
try {
  for (const mode of ['default', 'realsense', 'voiceOnly']) {
    const page = await browser.newPage({ viewport: {width:1440,height:900} });
    const errors = [];
    let depthRequests = 0;
    let rgbd;
    page.on('pageerror', e => { if (!errors.includes(e.message)) {errors.push(e.message); console.error(e.stack?.slice(0,400));} });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (![host, npc].includes(url.origin)) {
        errors.push('Unexpected remote request: '+url.origin);
        return route.abort();
      }
      if (url.pathname === '/api/rs/rgbd') {
        depthRequests++;
        if (!rgbd) return route.fulfill({status:503, json:{}});
        await new Promise(r => setTimeout(r,90));
        return route.fulfill({body:rgbd, contentType:'application/octet-stream',
          headers:{'X-Capture-Ms':String(Date.now())}});
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      window.videoRequests = window.audioRequests = window.samples = window.mapped = 0;
      const devices = navigator.mediaDevices;
      devices.enumerateDevices = async () => [
        {kind:'videoinput',deviceId:'obs',label:'OBS Virtual Camera'},
        {kind:'videoinput',deviceId:'usb',label:'HD Webcam'}
      ];
      devices.getUserMedia = async options => {
        window.selectedId=options.video?.deviceId?.exact;
        if (options.audio) window.audioRequests++;
        if (options.video) window.videoRequests++;
        if (options.video && window.denyOnce) {
          window.denyOnce = false;
          throw new DOMException('Test permission denial', 'NotAllowedError');
        }
        if (options.audio || !options.video) throw Error('Unexpected capture request');
        // Deterministic live video, independent of the OS or headless camera lifetime.
        const canvas = document.createElement('canvas');
        canvas.width=640; canvas.height=480;
        const ctx=canvas.getContext('2d');
        const stream=canvas.captureStream(15);
        const timer=setInterval(()=>{
          if (!stream.active) {clearInterval(timer);return;}
          ctx.fillStyle='#475569';
          ctx.fillRect(0,0,640,480);
          ctx.fillStyle='#fde68a';
          ctx.fillRect((performance.now()/10)%620,130,20,20);
        },60);
        return stream;
      };
      addEventListener('pose-sample', () => window.samples++);
      addEventListener('mapped-player', () => window.mapped++);
    });
    const query = mode === 'voiceOnly' ? 'cam=realsense&voiceOnly=1' : 'cam='+mode;
    await page.goto(host+'/?joint=1&safe=1&'+query, { waitUntil:'domcontentloaded' });
    const frame = await (await page.waitForSelector('#npc-scene')).contentFrame();
    await frame.waitForURL(npc+'/**',{waitUntil:'domcontentloaded'});
    await frame.waitForFunction(() => window.__npc?.perception, null, {timeout:60000});
    if (mode === 'voiceOnly') {
      await page.waitForSelector('#voice-panel');
      assert.equal(await page.locator('#player-stage, [data-camera-preview]').count(),0);
    } else {
      await page.waitForSelector('#player-stage canvas');
      if (mode === 'default') {
        assert.equal(await page.evaluate(() => window.videoRequests),0);
        const start = page.getByRole('button',{name:'开启普通摄像头',exact:true});
        const selector=page.getByLabel('选择普通摄像头');
        await page.waitForFunction(()=>document.querySelector('[aria-label="选择普通摄像头"]')?.value==='usb');
        await selector.selectOption('obs');
        await page.evaluate(() => {window.denyOnce=true});
        await start.click();
        await page.getByText('未获相机权限',{exact:false}).waitFor();
        assert.equal(await page.evaluate(()=>window.selectedId),'obs');
        await selector.selectOption('usb');
        await start.click();
        await page.waitForFunction(() => document.querySelector('[data-camera-preview] video')?.videoWidth > 0
          && window.samples >= 2 && window.mapped >= 2, null, {timeout:65000});
        assert.equal(await page.evaluate(() => window.videoRequests),2);
        assert.equal(await page.evaluate(()=>window.selectedId),'usb');
        await page.evaluate(() => {window.firstTrack=document.querySelector('[data-camera-preview] video').srcObject.getVideoTracks()[0]});
        const stop = page.getByTitle('关闭摄像头',{exact:true});
        await stop.click();
        await page.waitForFunction(() => !document.querySelector('[data-camera-preview] video').srcObject);
        assert.equal(await page.evaluate(() => window.firstTrack.readyState),'ended');
        const before = await page.evaluate(() => window.samples);
        await page.getByTitle('打开摄像头',{exact:true}).click();
        await page.waitForFunction(n => window.samples >= n+2, before, {timeout:45000});
        assert.equal(await page.evaluate(() => window.videoRequests),3);
      } else {
        await page.waitForFunction(() => document.querySelector('[data-camera-stats]')?.textContent.includes('正在重连'));
        const jpeg=await page.evaluate(()=>{
          const canvas=document.createElement('canvas');
          canvas.width=640; canvas.height=480;
          return canvas.toDataURL('image/jpeg').split(',')[1];
        });
        const depth=Buffer.alloc(320*240*2);
        for(let i=0;i<depth.length;i+=2) depth.writeInt16LE(1200,i);
        rgbd=Buffer.concat([depth,Buffer.from(jpeg,'base64')]);
        await page.waitForFunction(()=>window.samples>=2 && window.mapped>=2,null,{timeout:60000});
        assert.ok(depthRequests>=3);
      }
    }
    assert.equal(depthRequests > 0, mode === 'realsense');
    assert.equal(await page.evaluate(() => window.videoRequests > 0),mode === 'default');
    assert.equal(await page.evaluate(() => window.audioRequests),0);
    assert.deepEqual(errors,[]);
    console.log(mode, await page.evaluate(() => ({samples:window.samples, mapped:window.mapped})), {depthRequests});
    await page.close();
  }
} finally {
  await browser.close();
}

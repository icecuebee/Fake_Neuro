// A missing app bundle must leave instructions. A failed 3D model must leave the controls.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const host = 'http://127.0.0.1:4180';
const browser = await chromium.launch();
try {
  for (const failure of ['javascript', 'entry', 'stage', 'none']) {
    const page = await browser.newPage({javaScriptEnabled:failure !== 'javascript'});
    let blocked = false;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === 'http://127.0.0.1:5178')
        return route.fulfill({contentType:'text/html',body:'<body>NPC</body>'});
      if (url.origin !== host) return route.abort();
      if ((failure === 'entry' && /\/assets\/index-.*\.js$/.test(url.pathname)) ||
          (failure === 'stage' && /\/assets\/stage-.*\.js$/.test(url.pathname))) {
        blocked = true;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(host+'/?cam=default&safe=1&joint=1', {waitUntil:'domcontentloaded'});
    if (failure === 'entry' || failure === 'javascript') {
      await page.locator('#startup').waitFor({state:'visible'});
      assert.match(await page.locator('#startup').innerText(),/start-webcam\.cmd/);
      if (failure === 'entry') await page.getByText('页面脚本加载或运行失败').waitFor();
    } else {
      await page.getByRole('button',{name:'开启普通摄像头',exact:true}).waitFor();
      await page.locator(failure === 'stage' ? '#player-stage[role=alert]' : '#player-stage canvas').waitFor();
      assert.ok(await page.locator('#npc-scene').isVisible());
      assert.ok(await page.locator('#startup').isHidden());
    }
    assert.equal(blocked, failure === 'entry' || failure === 'stage');
    console.log('Startup OK:',failure);
    await page.close();
  }
} finally {
  await browser.close();
}

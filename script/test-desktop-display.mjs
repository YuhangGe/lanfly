// Headless UI regression. Build first; requires Google Chrome on macOS.
// Desktop HTTP endpoints and WebRTC are mocked; no real display or input is changed.
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = await mkdtemp(path.join(tmpdir(), 'lanfly-chat-ui-'));
const children = [];
let ws;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(name) {
  const p = spawn(
    process.execPath,
    [
      'dist/cli.js',
      '123456',
      '--no-open',
      '--no-discovery',
      '--port',
      '0',
      '--name',
      name,
      '--out',
      path.join(dir, name),
    ],
    {
      env: { ...process.env, LANFLY_CONFIG_DIR: path.join(dir, name + '-config') },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  children.push(p);
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(Error('Server startup timeout: ' + text)), 10000);
    p.stdout.on('data', (b) => {
      text += b;
      const m = text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ base: m[0], port: Number(m[1]) });
      }
    });
    p.stderr.on('data', (b) => {
      text += b;
    });
    p.on('error', reject);
  });
}
async function localRequest(server, method, path, input) {
  const r = await fetch(server.base + '/api/v1/local' + path, {
    method,
    headers: input ? { 'content-type': 'application/json' } : {},
    body: JSON.stringify(input),
  });
  if (!r.ok) throw Error(path + ': ' + (await r.text()));
  return r.json();
}
async function chrome() {
  const p = spawn(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      '--user-data-dir=' + path.join(dir, 'chrome'),
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  children.push(p);
  const url = await new Promise((resolve, reject) => {
    let logs = '';
    const timer = setTimeout(() => reject(Error('Chrome timeout: ' + logs)), 15000);
    p.stderr.on('data', (b) => {
      logs += b;
      const m = logs.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    p.on('error', reject);
  });
  ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let counter = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Runtime.exceptionThrown')
      console.error('Browser exception:', JSON.stringify(m.params));
    const item = pending.get(m.id);
    if (item) {
      pending.delete(m.id);
      if (m.error) item.reject(Error(JSON.stringify(m.error)));
      else item.resolve(m.result);
    }
  };
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++counter;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
}
try {
  const a = await start('Controlled UI'),
    b = await start('Controller Peer');
  await localRequest(a, 'POST', '/peers', { address: '127.0.0.1:' + b.port });
  const peer = (await localRequest(b, 'GET', '/state')).self;
  const session = {
    sessionId: 'minimize-test',
    role: 'controller',
    peerId: peer.id,
    peerName: peer.name,
    phase: 'accepted',
    controlRequested: true,
    control: true,
    width: 1440,
    height: 900,
    createdAt: Date.now(),
  };
  const call = await chrome();
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const run = (method, params = {}) => call(method, params, sessionId);
  await run('Page.enable');
  await run('Runtime.enable');
  await run('Page.addScriptToEvaluateOnNewDocument', {
    source: `(()=>{const ES=window.EventSource;window.EventSource=class extends ES{addEventListener(type,fn,...rest){if(type==='reload')return;if(type==='desktop')window.emitDesktop=payload=>fn(new MessageEvent('desktop',{data:JSON.stringify(payload)}));return super.addEventListener(type,fn,...rest);}};const original=window.fetch;window.desktopCalls=[];window.requests=[];window.errors=[];window.addEventListener('error',e=>window.errors.push(String(e.error??e.message)));window.addEventListener('unhandledrejection',e=>window.errors.push(String(e.reason)));const ce=console.error;console.error=(...args)=>{window.errors.push(args.map(String));ce(...args);};window.sent=[];window.dimensionsReady=false;window.passiveSession=JSON.parse(sessionStorage.getItem('desktop-ui-passive')??'null');
 Object.defineProperties(HTMLVideoElement.prototype,{videoWidth:{get:()=>window.dimensionsReady?1440:0},videoHeight:{get:()=>window.dimensionsReady?900:0}});
 window.RTCPeerConnection=class{connectionState='new';localDescription={sdp:'mock-offer'};createDataChannel(){this.dc={readyState:'connecting',send:v=>window.sent.push(JSON.parse(v)),close(){}};return this.dc;}addTransceiver(){}async createOffer(){return {type:'offer',sdp:'mock-offer'};}async setLocalDescription(){}async setRemoteDescription(){this.connectionState='connected';this.onconnectionstatechange?.();this.dc.readyState='open';this.dc.onopen?.();this.ontrack?.({streams:[new MediaStream()],receiver:{jitterBufferTarget:null,playoutDelayHint:null}});}async addIceCandidate(){}close(){}};
window.fetch=async(url,opts)=>{if(typeof url==='string'&&url.startsWith('/api/v1/local/desktop/')){window.desktopCalls.push(url);if(opts?.body)window.requests.push({url,input:JSON.parse(opts.body)});const name=url.slice('/api/v1/local/desktop/'.length).split('/')[0];if(name==='stop'){if(window.failDesktopStop)return new Response(JSON.stringify({error:'PEER_UNREACHABLE'}),{status:502});window.passiveSession=null;sessionStorage.removeItem('desktop-ui-passive');}const data=name==='state'?{sessions:window.passiveSession?[window.passiveSession]:[],resolutions:{[${JSON.stringify(peer.name)}]:'fit'}}:name==='displays'?{supported:true,current:{width:2560,height:1600},modes:[{width:1280,height:800},{width:1440,height:900},{width:2560,height:1600}]}:name==='sessions'?${JSON.stringify(session)}:name==='offer'?{sdp:'mock-answer',width:1440,height:900}:name==='keyboard'?(window.nativeKeyboard?{supported:true,active:JSON.parse(opts.body).active,events:(window.nativeKeys??[]).splice(0)}:{supported:false,active:false,events:[]}):name==='status'?{supported:true,available:true,screenRecording:false,accessibility:true,inputMonitoring:!window.denyKeyboard,screens:1,display:{width:2940,height:1912,logicalWidth:1470,logicalHeight:956,scale:2}}:{};return new Response(JSON.stringify(data),{status:200});}return original(url,opts);};})()`,
  });
  const evaluate = async (expression) => {
    const r = await run('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  async function wait(expression, label) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await pause(50);
    }
    console.error('Page body:', await evaluate('document.body.innerText'));
    console.error(
      'Diagnostics:',
      await evaluate(
        `({errors:window.errors,calls:window.desktopCalls,requests:window.requests,dialogs:Array.from(document.querySelectorAll('dialog')).map(e=>({open:e.open,html:e.outerHTML}))})`,
      ),
    );
    throw Error('Timed out: ' + label);
  }
  async function clickControl(selector) {
    const point = await evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
    })()`);
    await run('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await run('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...point,
      button: 'left',
      clickCount: 1,
    });
    await run('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...point,
      button: 'left',
      clickCount: 1,
    });
  }
  async function checkCloseButton() {
    const closeStyle = `getComputedStyle(document.querySelector('button[aria-label="关闭远程桌面"]')).backgroundColor`;
    if ((await evaluate(closeStyle)) !== 'rgba(0, 0, 0, 0)')
      throw Error('Close button should be unfilled at rest');
    const closeCenter = await evaluate(`(() => {
    const rect = document.querySelector('button[aria-label="关闭远程桌面"]').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
    await run('Input.dispatchMouseEvent', { type: 'mouseMoved', ...closeCenter });
    await wait(`${closeStyle} === 'rgb(179, 62, 62)'`, 'red hover on the close button');
  }
  async function selectZoom(current, next) {
    const stage = 'document.querySelector(".desktop-stage")';
    const trigger = 'button[aria-label="缩放"]';
    await evaluate(`${stage}.focus()`);
    const status = await evaluate(
      'document.querySelector(".desktop-view-status").innerText.trim()',
    );
    if (status !== peer.name)
      throw Error(`Expected device name ${peer.name}, got ${JSON.stringify(status)}`);
    const bounds = `document.querySelector('.desktop-view-toolbar').getBoundingClientRect().toJSON()`;
    const before = await evaluate(bounds);
    const fullscreen = await evaluate('Boolean(document.fullscreenElement)');
    const chevronVisible = await evaluate(
      "document.querySelector('.desktop-zoom-chevron').getBoundingClientRect().width > 0",
    );
    if (chevronVisible === fullscreen) throw Error('Unexpected zoom chevron visibility');
    await clickControl(trigger);
    await wait(
      'document.querySelectorAll(".desktop-zoom-options [role=option]").length === 6',
      'zoom options',
    );
    if (fullscreen) {
      const after = await evaluate(bounds);
      if (['x', 'y', 'width', 'height'].some((key) => before[key] !== after[key]))
        throw Error('Opening zoom changed the fullscreen toolbar bounds');
      const menu = await evaluate(
        "document.querySelector('.desktop-zoom-options').getBoundingClientRect().toJSON()",
      );
      if (menu.right > before.left) throw Error('Zoom menu overlaps the toolbar');
      await run('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: (menu.right + before.left) / 2,
        y: menu.top + 16,
      });
      await wait(
        "document.querySelector('.desktop-zoom-trigger').getAttribute('aria-expanded') === 'true'",
        'hover path to zoom options',
      );
    }
    if (
      (await evaluate(
        'document.querySelector(".desktop-zoom-options [aria-selected=true]").getAttribute("aria-label")',
      )) !== current
    )
      throw Error('Incorrect current zoom');
    if (!(await evaluate(`document.activeElement === ${stage}`)))
      throw Error('Opening zoom took focus');
    await clickControl(`[role=option][aria-label="${next}"]`);
    await wait(
      `document.querySelector('${trigger}').title.includes('${next}') && !document.querySelector('.desktop-zoom-options')`,
      'new zoom selection',
    );
    if (!(await evaluate(`document.activeElement === ${stage}`)))
      throw Error('Choosing zoom took focus');
  }
  await run('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await run('Page.navigate', { url: a.base });
  await wait(`Boolean(document.querySelector('button[aria-label="远程桌面"]'))`, 'desktop launch');
  async function editHostName(name, self = false) {
    await clickControl(
      self
        ? 'header button[aria-label="修改设备名称"]'
        : 'button[aria-label="修改设备名称"]:not(header *)',
    );
    await wait("Boolean(document.querySelector('dialog[open] input'))", 'peer name editor');
    await evaluate(`(() => {
      const input = document.querySelector('dialog[open] input');
      input.value = ${JSON.stringify(name)};
      input.dispatchEvent(new Event('input', {bubbles:true}));
      input.form.requestSubmit();
    })()`);
    await wait("!document.querySelector('dialog[open]')", 'saved peer name');
  }
  await editHostName('Studio Mac');
  await wait(
    "document.querySelector('.peer-row').innerText.includes('Studio Mac')",
    'owner name in peer list',
  );
  await run('Page.reload');
  await wait(
    "document.querySelector('.peer-row')?.innerText.includes('Studio Mac') && !!document.querySelector('button[title=\"远程桌面：Studio Mac\"]')",
    'saved name in list and conversation',
  );
  await editHostName(peer.name);
  await wait(
    `document.querySelector('.peer-row')?.innerText.includes(${JSON.stringify(peer.name)})`,
    'original peer name restored',
  );
  await editHostName('Viewer Mac', true);
  await wait(
    "document.querySelector('header').innerText.includes('Viewer Mac')",
    'renamed local host',
  );
  await pause(1500);
  await evaluate(`document.querySelector('button[aria-label="远程桌面"]').click()`);
  await wait(
    `document.querySelector('select[aria-label="远端显示尺寸"]')?.options.length===5`,
    'supported modes loaded',
  );
  await wait(
    `document.querySelector('select[aria-label="远端显示尺寸"]').value==='fit'`,
    'saved pair preference',
  );
  await evaluate(
    `(()=>{const e=document.querySelector('select[aria-label="帧率"]');if(!e)throw Error('Missing frame rate menu');e.value='60';e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await pause(30);
  await evaluate(
    `window.denyKeyboard=true;Array.from(document.querySelectorAll('button')).find(e=>e.innerText==='开始远程桌面').click()`,
  );
  await wait(
    `Boolean(document.querySelector('[role="alert"]')?.textContent.includes('主控端缺少键鼠权限'))`,
    'missing controller keyboard permission',
  );
  if (await evaluate(`window.requests.some(e=>e.url==='/api/v1/local/desktop/sessions')`))
    throw Error('Sent request before permissions were granted');
  await evaluate(
    `window.denyKeyboard=false;Array.from(document.querySelectorAll('button')).find(e=>e.innerText==='开始远程桌面').click()`,
  );
  await wait(
    `Boolean(document.querySelector('[aria-label="远程桌面画面"] video'))`,
    'stage mounted',
  );
  await pause(100);
  await evaluate(
    `(()=>{window.dimensionsReady=true;document.querySelector('video').dispatchEvent(new Event('loadedmetadata'));})()`,
  );
  await pause(100);
  await evaluate(
    `(()=>{const e=document.querySelector('[aria-label="远程桌面画面"]'),r=e.getBoundingClientRect();e.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true}));e.dispatchEvent(new PointerEvent('pointerup',{button:0,pointerId:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true}));})()`,
  );
  const sent = await evaluate('window.sent');
  if (!sent.some((e) => e.t === 'button' && e.down))
    throw Error('Late video metadata did not attach mouse input: ' + JSON.stringify(sent));
  const request = (await evaluate('window.requests')).find(
    (e) => e.url === '/api/v1/local/desktop/sessions',
  );
  if (
    request?.input?.resolution?.width !== 2560 ||
    request?.input?.resolution?.height !== 1600 ||
    request?.input?.fps !== 60 ||
    request?.input?.resolutionChoice !== 'fit'
  )
    throw Error('Resolution was not sent: ' + JSON.stringify(request));
  if (await evaluate(`document.body.innerText.includes('切换远端输入法')`))
    throw Error('Input-source button still shown');
  const styles = await evaluate(
    `(()=>{const pan=document.querySelector('button[aria-label="拖动画面"]'),zoom=document.querySelector('button[aria-label="缩放"]');return {pan:getComputedStyle(pan).borderWidth,zoom:getComputedStyle(zoom).borderWidth}})()`,
  );
  if (styles.pan !== '0px' || styles.zoom !== '0px')
    throw Error('Desktop action styles: ' + JSON.stringify(styles));
  await checkCloseButton();
  const original = await evaluate(
    `(()=>{const r=document.querySelector('video').getBoundingClientRect(),d=document.querySelector('dialog').getBoundingClientRect();return {width:r.width,dialogWidth:d.width};})()`,
  );
  if (original.dialogWidth < 1500)
    throw Error('Expanded dialog does not fill window: ' + JSON.stringify(original));
  await selectZoom('适应窗口', '200%');
  await pause(80);
  const zoomed = await evaluate(`document.querySelector('video').getBoundingClientRect().width`);
  if (Math.abs(zoomed - original.width * 2) > 2)
    throw Error(
      'Zoom incorrect: ' +
        JSON.stringify({
          original,
          zoomed,
          state: await evaluate(
            `({stage:document.querySelector('[aria-label="远程桌面画面"]').getBoundingClientRect().toJSON(),style:document.querySelector('video').getAttribute('style'),zoom:document.querySelector('button[aria-label="缩放"]').title})`,
          ),
        }),
    );
  await evaluate(`document.querySelector('button[aria-label="拖动画面"]').click()`);
  await pause(40);
  const before = await evaluate(`document.querySelector('video').getBoundingClientRect().left`);
  await evaluate(
    `(()=>{window.sent=[];const e=document.querySelector('[aria-label="远程桌面画面"]'),r=e.getBoundingClientRect();for(const [type,x,y] of [['pointerdown',0,0],['pointermove',100,50],['pointerup',100,50]])e.dispatchEvent(new PointerEvent(type,{button:0,pointerId:4,clientX:r.x+r.width/2+x,clientY:r.y+r.height/2+y,bubbles:true}));})()`,
  );
  await pause(40);
  const after = await evaluate(`document.querySelector('video').getBoundingClientRect().left`);
  if (Math.abs(after - before - 100) > 2) throw Error('Pan incorrect: ' + before + ' -> ' + after);
  if ((await evaluate('window.sent')).some((e) => e.t === 'button' || e.t === 'move'))
    throw Error('Pan forwarded remote mouse events');
  await evaluate(`document.querySelector('button[aria-label="拖动画面"]').click()`);
  await pause(40);
  const expected = await evaluate(
    `(()=>{window.sent=[];const e=document.querySelector('[aria-label="远程桌面画面"]'),r=e.getBoundingClientRect(),v=document.querySelector('video').getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;e.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:5,clientX:x,clientY:y,bubbles:true}));e.dispatchEvent(new PointerEvent('pointerup',{button:0,pointerId:5,clientX:x,clientY:y,bubbles:true}));return {x:(x-v.x)/v.width,y:(y-v.y)/v.height};})()`,
  );
  const click = (await evaluate('window.sent')).find((e) => e.t === 'button' && e.down);
  if (!click || Math.abs(click.x - expected.x) > 0.001 || Math.abs(click.y - expected.y) > 0.001)
    throw Error('Click coordinate mismatch: ' + JSON.stringify({ click, expected }));
  await evaluate(
    `document.querySelector('[aria-label="远程桌面画面"]').parentElement.requestFullscreen()`,
  );
  await pause(80);
  const full = await evaluate(
    `({active:!!document.fullscreenElement,toolbar:!!document.fullscreenElement.querySelector('button[aria-label="缩放"]'),width:document.querySelector('[aria-label="远程桌面画面"]').clientWidth})`,
  );
  if (!full.active || !full.toolbar || full.width < 1500)
    throw Error('Fullscreen layout failed: ' + JSON.stringify(full));
  const rightEdge = (await evaluate('innerWidth')) - 2;
  const fullBounds = await evaluate(
    `(()=>{const r=document.querySelector('[aria-label="远程桌面画面"]').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,screenWidth:innerWidth,screenHeight:innerHeight,toolbar:getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility};})()`,
  );
  if (
    fullBounds.x !== 0 ||
    fullBounds.y !== 0 ||
    Math.abs(fullBounds.width - fullBounds.screenWidth) > 1 ||
    Math.abs(fullBounds.height - fullBounds.screenHeight) > 1
  )
    throw Error('Fullscreen has reserved space: ' + JSON.stringify(fullBounds));
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 800, y: 500 });
  await pause(200);
  if (
    (await evaluate(
      `getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility`,
    )) !== 'hidden'
  )
    throw Error('Fullscreen toolbar did not hide');
  if (
    !(await evaluate(
      `getComputedStyle(document.querySelector('.desktop-tools-hint')).visibility === 'visible'`,
    ))
  )
    throw Error('Collapsed fullscreen toolbar did not show its hint');
  const hintSquare = await evaluate(`(() => {
    const hint = document.querySelector('.desktop-tools-hint');
    const bounds = hint.getBoundingClientRect();
    return bounds.width === bounds.height && parseFloat(getComputedStyle(hint).borderRadius) > 0;
  })()`);
  if (!hintSquare) throw Error('Fullscreen hint must be a rounded square');
  for (const point of [
    { x: rightEdge, y: 550 },
    { x: rightEdge - 220, y: 20 },
  ]) {
    await run('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await pause(180);
    if (
      (await evaluate(
        "getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility",
      )) !== 'hidden'
    )
      throw Error('Toolbar opened outside the upper-right corner');
  }
  await evaluate('window.sent=[]');
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rightEdge - 110, y: 310 });
  await pause(200);
  if (
    (await evaluate(
      `getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility`,
    )) !== 'visible'
  )
    throw Error('Entering the upper-right corner did not reveal the toolbar');
  await evaluate('window.sent=[]');
  const toolbar = await evaluate(
    `(()=>{const r=document.querySelector('.desktop-view-toolbar').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  if (
    toolbar.x < rightEdge - 150 ||
    toolbar.y > 240 ||
    !(await evaluate(
      `getComputedStyle(document.querySelector('.desktop-view-actions')).flexDirection === 'column'`,
    ))
  )
    throw Error('Fullscreen toolbar is not vertical in the upper-right corner');
  const compact = await evaluate(`(() => {
    const name = document.querySelector('.desktop-view-status strong');
    const first = document.querySelector('.desktop-view-actions button').getBoundingClientRect();
    const panel = document.querySelector('.desktop-view-toolbar').getBoundingClientRect();
    const text = name.getBoundingClientRect();
    const dot = name.previousElementSibling.getBoundingClientRect();
    const style = getComputedStyle(name);
    return style.writingMode === 'vertical-rl' && style.textOrientation === 'mixed' &&
      dot.width === 4 && Math.abs(dot.top - first.top - 8) <= 1 && text.top > dot.bottom &&
      text.left >= first.right && panel.width < 90 && panel.height === 214;
  })()`);
  if (!compact) throw Error('Unexpected hostname placement in the fullscreen toolbar');
  await checkCloseButton();
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: toolbar.x, y: toolbar.y });
  await selectZoom('200%', '150%');
  if ((await evaluate('window.sent')).some((e) => e.t === 'button' || e.t === 'move'))
    throw Error('Fullscreen toolbar forwarded mouse events');
  const panButton = 'button[aria-label="拖动画面"]';
  const wheelPan = await evaluate(`(() => {
    const button = document.querySelector('${panButton}');
    const video = document.querySelector('video');
    const before = video.getBoundingClientRect();
    const event = new WheelEvent('wheel', { deltaX: 18, deltaY: 26, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    const after = video.getBoundingClientRect();
    return { x: before.left - after.left, y: before.top - after.top, handled: event.defaultPrevented };
  })()`);
  if (
    !wheelPan.handled ||
    Math.abs(wheelPan.x - 18) > 1 ||
    Math.abs(wheelPan.y - 26) > 1 ||
    (await evaluate('window.sent')).some((e) => e.t === 'wheel')
  )
    throw Error(
      'Wheel on the inactive pan button did not move the video locally: ' +
        JSON.stringify(wheelPan),
    );
  await evaluate(`document.querySelector('${panButton}').click()`);
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 800, y: 500 });
  await pause(200);
  if (
    (await evaluate(
      `getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility`,
    )) !== 'visible'
  )
    throw Error('Toolbar did not stay open in pan mode');
  await evaluate(`document.querySelector('${panButton}').click()`);
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 800, y: 500 });
  await pause(200);
  if (
    (await evaluate(
      `getComputedStyle(document.querySelector('.desktop-view-toolbar')).visibility`,
    )) !== 'hidden'
  )
    throw Error('Toolbar stayed open after changing zoom and leaving');
  await run('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rightEdge - 110, y: 310 });
  await pause(180);
  await evaluate(
    `document.fullscreenElement.querySelector('button[aria-label="退出全屏"]').click()`,
  );
  await wait(`!document.fullscreenElement`, 'exit fullscreen from floating toolbar');

  await evaluate(
    `document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}));window.sent=[];document.querySelector('[aria-label="远程桌面画面"]').parentElement.requestFullscreen()`,
  );
  await wait(`Boolean(document.fullscreenElement)`, 'fullscreen before DOM Escape');
  await evaluate(
    `document.querySelector('[aria-label="远程桌面画面"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))`,
  );
  await wait(`!document.fullscreenElement`, 'DOM Escape exits fullscreen');
  await evaluate(
    `document.querySelector('[aria-label="远程桌面画面"]').dispatchEvent(new KeyboardEvent('keyup',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))`,
  );
  if (!(await evaluate(`Boolean(document.querySelector('dialog[open]'))`)))
    throw Error('Escape closed the desktop dialog');
  if ((await evaluate('window.requests')).some((r) => r.url === '/api/v1/local/desktop/stop'))
    throw Error('Escape stopped the desktop session');
  if ((await evaluate('window.sent')).some((e) => e.t === 'key' && e.key === 53))
    throw Error('Fullscreen Escape leaked to the remote');
  await evaluate(`document.querySelector('button[aria-label="关闭远程桌面"]').click()`);
  await wait(`!document.querySelector('dialog[open]')`, 'controller X stops and closes');
  const controlled = {
    ...session,
    role: 'controlled',
    sessionId: 'passive-ui-test',
    phase: 'connected',
  };
  await evaluate(
    `window.passiveSession=${JSON.stringify(controlled)};window.emitDesktop({type:'accepted',session:window.passiveSession})`,
  );
  await wait(
    `Boolean(document.querySelector('button[aria-label="停止远程桌面"]'))`,
    'passive stop entry',
  );
  if (await evaluate(`Boolean(document.querySelector('dialog[open]'))`))
    throw Error('Passive acceptance opened a dialog');
  if (
    (await evaluate(
      `getComputedStyle(document.querySelector('button[aria-label="停止远程桌面"]')).backgroundColor`,
    )) !== 'rgb(179, 62, 62)'
  )
    throw Error('Passive stop entry is not red');
  await evaluate(
    `window.failDesktopStop=true;document.querySelector('button[aria-label="停止远程桌面"]').click()`,
  );
  await wait(
    `window.requests.filter(r=>r.url==='/api/v1/local/desktop/stop').length===2 && !document.querySelector('button[aria-label="停止远程桌面"]').disabled`,
    'stop failure allows retry',
  );
  await evaluate(
    `window.failDesktopStop=false;document.querySelector('button[aria-label="停止远程桌面"]').click()`,
  );
  await wait(
    `!document.querySelector('button[aria-label="停止远程桌面"]') && Boolean(document.querySelector('button[aria-label="远程桌面"]'))`,
    'stop restores desktop entry',
  );
  const stopCalls = (await evaluate('window.requests')).filter(
    (r) => r.url === '/api/v1/local/desktop/stop',
  );
  if (stopCalls.length !== 3 || stopCalls.some((r) => r.input.reason !== 'USER_STOPPED'))
    throw Error('Unexpected stop requests: ' + JSON.stringify(stopCalls));
  if (stopCalls.slice(1).some((r) => r.input.sessionId !== controlled.sessionId))
    throw Error('Stopped the wrong passive session');
  await evaluate(
    `sessionStorage.setItem('desktop-ui-passive',${JSON.stringify(JSON.stringify(controlled))})`,
  );
  await run('Page.reload');
  await wait(
    `Boolean(document.querySelector('button[aria-label="停止远程桌面"]'))`,
    'passive resume entry',
  );
  if (await evaluate(`Boolean(document.querySelector('dialog[open]'))`))
    throw Error('Passive resume opened a dialog');
  await evaluate(
    `window.passiveSession=null;window.emitDesktop({type:'ended',sessionId:${JSON.stringify(controlled.sessionId)},reason:'STOPPED'})`,
  );
  await wait(
    `!document.querySelector('button[aria-label="停止远程桌面"]')`,
    'remote end clears stop entry',
  );
  const controller = { ...session, phase: 'connected' };
  const hasIndicator =
    "Boolean(document.querySelector('button[aria-label=远程桌面] .desktop-control-indicator'))";
  await evaluate(
    `window.emitDesktop({type:'accepted',session:${JSON.stringify({ ...controller, peerId: 'other-device' })}})`,
  );
  if (await evaluate(hasIndicator)) throw Error('Controller indicator appeared on the wrong peer');
  await evaluate(`window.emitDesktop({type:'accepted',session:${JSON.stringify(controller)}})`);
  await wait(hasIndicator, 'controller indicator on the active peer');
  await evaluate(
    `sessionStorage.setItem('desktop-ui-passive',${JSON.stringify(JSON.stringify(controller))})`,
  );
  await run('Page.reload');
  await wait(hasIndicator, 'restore controller indicator from desktop state');
  await wait(
    "getComputedStyle(document.querySelector('.desktop-control-indicator')).animationName === 'lanfly-pulse'",
    'controller pulse',
  );
  await evaluate(
    `window.passiveSession=null;sessionStorage.removeItem('desktop-ui-passive');window.emitDesktop({type:'ended',sessionId:${JSON.stringify(controller.sessionId)}})`,
  );
  await wait('!' + hasIndicator, 'clear controller indicator when the session ends');
  console.log(
    'PASS: red X, borderless pan, focus-preserving icon zoom, passive accept/resume without dialogs, stop/retry/end',
  );
  await evaluate(
    `window.nativeKeyboard=true;window.nativeKeys=[];window.dimensionsReady=true;document.querySelector('button[aria-label="远程桌面"]').click()`,
  );
  await wait(
    `Boolean(document.querySelector('select[aria-label="帧率"]'))`,
    'new session settings',
  );
  await evaluate(
    `Array.from(document.querySelectorAll('button')).find(e=>e.innerText==='开始远程桌面').click()`,
  );
  await wait(
    `Boolean(document.querySelector('[aria-label="远程桌面画面"] video'))`,
    'native keyboard stage',
  );
  await run('Page.bringToFront');
  await evaluate(
    `document.querySelector('video').dispatchEvent(new Event('loadedmetadata'));document.querySelector('[aria-label="远程桌面画面"]').focus()`,
  );
  await wait(
    `window.requests.some(r=>r.url==='/api/v1/local/desktop/keyboard'&&r.input.active)`,
    'native keyboard focused',
  );
  await evaluate(
    `document.querySelector('[aria-label="远程桌面画面"]').parentElement.requestFullscreen()`,
  );
  await wait(`Boolean(document.fullscreenElement)`, 'fullscreen before native Escape');
  await evaluate(
    `window.sent=[];window.nativeKeys.push({t:'key',key:53,down:true,flags:0},{t:'key',key:53,down:false,flags:0})`,
  );
  await wait(`!document.fullscreenElement`, 'native Escape exits fullscreen');
  if ((await evaluate('window.sent')).some((e) => e.t === 'key' && e.key === 53))
    throw Error('Native fullscreen Escape leaked to the remote');
  await evaluate(
    `document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}));window.nativeKeys.push({t:'key',key:53,down:true,flags:0},{t:'key',key:53,down:false,flags:0})`,
  );
  await wait(
    `window.sent.filter(e=>e.t==='key'&&e.key===53).length===2`,
    'native Escape forwarded outside fullscreen',
  );
  if (
    !(await evaluate(`Boolean(document.querySelector('dialog[open]'))`)) ||
    (await evaluate('window.requests')).some((r) => r.url === '/api/v1/local/desktop/stop')
  )
    throw Error('Native Escape closed or stopped the session');
  await evaluate(`document.querySelector('button[aria-label="关闭远程桌面"]').click()`);
  await wait(`!document.querySelector('dialog[open]')`, 'native session closes with X');
  console.log(
    'PASS: DOM/native Escape exit fullscreen without stopping; normal Escape still reaches remote',
  );
  await pause(80);
  console.log(
    'PASS: resolution menu and request, fill/fullscreen, zoom/pan, accurate clicks and removed source button',
  );
} finally {
  ws?.close();
  for (const child of children.reverse()) child.kill('SIGTERM');
}

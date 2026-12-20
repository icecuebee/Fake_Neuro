import * as THREE from 'three';

// 试验标记固定在世界中。准星标出腕骨目标，颜色只说明本次解算结果。
export function bindReachLab({ scene, reach, occupied }) {
  const get = id => document.getElementById('reach-' + id);
  const style = get('style'), side = get('side'), stop = get('stop'), status = get('status');
  const buttons = Array.from(get('targets').querySelectorAll('button'));
  const marker = new THREE.Group();
  marker.name = 'reachTarget';
  const ink = new THREE.MeshBasicMaterial({ color: 0x57e1d2, side: THREE.DoubleSide,
    transparent: true, opacity: 0.92, depthTest: false, depthWrite: false });
  for (const shape of [new THREE.RingGeometry(0.019, 0.023, 48), new THREE.CircleGeometry(0.005, 20)]) {
    const mesh = new THREE.Mesh(shape, ink);
    mesh.renderOrder = 100;
    marker.add(mesh);
  }
  const rim = new THREE.Mesh(new THREE.RingGeometry(0.017, 0.025, 48),
    new THREE.MeshBasicMaterial({ color: 0x182027, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
  rim.renderOrder = 99;
  marker.add(rim);
  const wrist = new THREE.Group();
  wrist.name = 'reachWrist';
  for (const [radius, color, order] of [[0.012, 0xffffff, 101], [0.008, 0x1764ae, 102]]) {
    const dot = new THREE.Mesh(new THREE.CircleGeometry(radius, 18),
      new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false }));
    dot.renderOrder = order;
    wrist.add(dot);
  }
  wrist.visible = false;
  scene.add(wrist);
  marker.visible = false;
  scene.add(marker);
  const labels = { protected: '已避开躯干', reached: '已到达', limited: '超出范围', cancelled: '已取消',
    missed: '未达精度', invalid: '骨骼不可用' };
  const cm = m => m < 0.0005 ? '小于 0.1 厘米' : (m * 100).toFixed(1) + ' 厘米';
  let current = null;
  for (const button of buttons) {
    button.onclick = () => {
      if (occupied()) {
        status.textContent = '请等当前表演结束';
        return;
      }
      const target = reach.preset(side.value, Number(button.dataset.forward), Number(button.dataset.out ?? 0),
        Number(button.dataset.height ?? 0));
      if (!reach.start(side.value, target, style.value)) {
        status.textContent = '当前手臂无法试演';
        return;
      }
      current = button;
      marker.position.copy(target);
      for (const b of buttons) b.setAttribute('aria-pressed', String(current === b));
      side.disabled = true;
      stop.disabled = false;
    };
  }
  stop.onclick = () => reach.cancel();
  return function update(camera) {
    if (!current) return;
    const s = reach.state;
    const done = !reach.active;
    marker.visible = !done && s.phase !== 'return';
    marker.quaternion.copy(camera.quaternion);
    wrist.visible = marker.visible && !!s?.wrist;
    if (wrist.visible) {
      wrist.position.copy(s.wrist);
      wrist.quaternion.copy(camera.quaternion);
    }
    ink.color.setHex(s?.limited ? 0xffb66c : 0x57e1d2);
    stop.disabled = done || s.phase === 'return';
    let text = '已复位';
    if (s) {
      const result = labels[s.outcome] ?? (s.protected ? '避让中' : s.limited ? '超出范围' : s.phase === 'hold' ? '保持' : '伸手中');
      const metric = s.maxError == null || s.outcome === 'cancelled' ? ''
        : (s.outcome === 'limited' || s.limited ? ' · 仍差 ' : ' · 最大误差 ') + cm(s.maxError);
      text = (s.side === 'left' ? '左手' : '右手') + ' · ' + result + metric;
    }
    if (status.textContent !== text) status.textContent = text;
    if (done) {
      current.setAttribute('aria-pressed', 'false');
      current = null;
      side.disabled = false;
    }
  };
}

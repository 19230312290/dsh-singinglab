// A separate build entry. Runs only inside a unique-origin sandbox. All inputs
// arrive over a private MessagePort and the scene has no host API or network.
import { createScene, bytesSource, type SceneInstance } from 'webwallgl';
import type { SceneControls } from './wallRender';

window.addEventListener('message', event => {
  if (event.source !== parent || !event.ports[0]) return;
  const port = event.ports[0];
  let scene: SceneInstance | undefined;
  let ready = false;
  let current: SceneControls = event.data.settings;
  const spectrum = new Float32Array(64);
  const audio = { snapshot: () => ({ left: spectrum, right: spectrum }) };
  const fail = (err: unknown) => {
    port.postMessage({ error: err instanceof Error ? err.message : '场景渲染失败' });
  };
  // WebWallGL sizes its drawing buffer inside the render loop. A paused
  // scene otherwise stretches the banner's last buffer across the full page.
  let redraw = 0;
  const paintPaused = () => {
    if (!scene || !ready || !current.paused || !scene.paused || document.hidden) return;
    scene.resume(); // controls() has already muted paused scenes
    const finish = () => {
      redraw = 0;
      if (!scene || !current.paused) return;
      if (scene.stats.running || document.hidden) scene.pause();
      else redraw = requestAnimationFrame(finish);
    };
    redraw = requestAnimationFrame(finish);
  };
  window.addEventListener('resize', paintPaused);
  const update = (next: SceneControls, prev?: SceneControls) => {
    if (!scene) return;
    if (next.fit !== prev?.fit) scene.setFit(next.fit);
    if (next.fps !== prev?.fps) scene.setFps(next.fps);
    if (next.muted !== prev?.muted) scene.setVolume(next.muted ? 0 : .5);
    if (next.quality !== prev?.quality) {
      const level = next.quality === 1 ? 'high' : next.quality === .75 ? 'medium' : 'low';
      // setRenderDpr tears down the GL context. These quality controls update in place.
      scene.setVideoTexScale(next.quality);
      scene.setQuality({ particles: level, postProcessing: level });
    }
    if (!next.mouse && prev?.mouse) scene.pointerLeave();
    if (!next.reactive) spectrum.fill(0);
    if (JSON.stringify(next.properties) !== JSON.stringify(prev?.properties)) scene.setProperties(next.properties);
    if (next.paused !== prev?.paused) next.paused ? scene.pause() : scene.resume();
  };
  port.onmessage = ({ data }) => {
    try {
      if (data.bars) {
        if (current.reactive) spectrum.set(data.bars);
      } else if (data.pointer) {
        if (!ready || !current.mouse || current.paused) return;
        const { x, y, buttons, inside } = data.pointer;
        if (inside) scene?.pushPointer(x, y, buttons);
        else scene?.pointerLeave();
      } else {
        const previous = current;
        current = data;
        if (ready) {
          update(current, previous);
          if (current.fit !== previous.fit) paintPaused();
        }
      }
    } catch (err) { fail(err); }
  };
  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(redraw);
    window.removeEventListener('resize', paintPaused);
    port.close();
    scene?.destroy({ releasePkgCache: true });
    scene = undefined;
  }, { once: true });
  const start = async () => {
    scene = createScene(document.body, {
      scripts: false, audio, properties: current.properties, fit: current.fit, volume: 0,
      fps: current.fps, renderDpr: Math.min(1.5, window.devicePixelRatio || 1),
    });
    scene.on('error', fail);
    await scene.load(bytesSource(event.data.pkg, event.data.meta));
    if (!scene) return;
    if (!scene.info?.layerCount) throw Error('场景中没有可绘制的图层');
    scene.canvas.addEventListener('webglcontextlost', () => fail(Error('显卡已释放该场景，请重试。')), { once: true });
    // Render one frame before pausing a project restored in its paused state.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (!scene) return;
    update(current);
    ready = true;
    port.postMessage({ ready: true });
  };
  void start().catch(fail);
}, { once: true });

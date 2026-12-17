const directions = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
  iso: [1, 0.75, -1],
}
function render(a) {
  const width = a.width || 768,
    height = a.height || width
  const views = a.views || [a.camera ? 'custom' : 'iso'],
    times = a.times || [null]
  const count = views.length * times.length
  if (count * width * height > 16777216 || count > 32 || (a.camera && a.views))
    fail('invalid_arguments', 'Image budget or camera conflict')
  const part = a.target && unique(a.target, allNodes())
  const clip = a.animation
    ? unique(a.animation, Animation.all)
    : a.times && Animation.selected
  if (a.times && !clip) fail('unknown_animation')
  const saved = capture(),
    v = Preview.selected,
    r = v.renderer
  const originalSize = r.getSize(new THREE.Vector2()),
    ratio = r.getPixelRatio()
  const background = Canvas.scene.background
  const visible = Outliner.elements.map((n) => [n, n.mesh?.visible])
  const images = [],
    frames = []
  const sheet = count > 1 && a.layout !== 'separate'
  const cols = Math.ceil(Math.sqrt(count)),
    canvas = document.createElement('canvas')
  canvas.width = width * cols
  canvas.height = (height + 22) * Math.ceil(count / cols)
  const ctx = canvas.getContext('2d')
  try {
    if (clip) {
      Timeline.pause()
      Modes.options.animate.select()
      clip.select()
    }
    const nodes = Outliner.elements.filter(
      (n) => !part || n === part || n.isChildOf?.(part),
    )
    const box = new THREE.Box3()
    function pose(t) {
      if (clip) {
        Timeline.setTime(t ?? 0)
        Animator.preview()
      }
      Canvas.scene.updateMatrixWorld(true)
      if (part)
        for (const [n] of visible)
          if (n.mesh && !nodes.includes(n)) n.mesh.visible = false
    }
    for (const t of times) {
      pose(t)
      // Exclude transient child objects such as selection outlines and handles.
      for (const { mesh } of nodes) {
        if (!mesh?.visible || !mesh.geometry) continue
        mesh.geometry.computeBoundingBox()
        box.union(
          mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld),
        )
      }
    }
    const center = box.getCenter(new THREE.Vector3()),
      span = Math.max(1, box.getSize(new THREE.Vector3()).length() * 1.12)
    r.setPixelRatio(1)
    r.setSize(width, height, false)
    Canvas.scene.background = a.background
      ? new THREE.Color(a.background)
      : null
    for (const view of views)
      for (const time of times) {
        checkpoint()
        pose(time)
        const aspect = width / height
        let cam
        if (view === 'current') {
          cam = v.camera.clone()
          if (cam.isPerspectiveCamera) cam.aspect = aspect
          else {
            cam.right = cam.top * aspect
            cam.left = -cam.right
          }
        } else {
          const opt = a.camera || {},
            h = opt.span || span / Math.min(1, aspect)
          cam =
            opt.projection === 'perspective'
              ? new THREE.PerspectiveCamera(opt.fov || 45, aspect, 0.01, 100000)
              : new THREE.OrthographicCamera(
                  (-h * aspect) / 2,
                  (h * aspect) / 2,
                  h / 2,
                  -h / 2,
                  0.01,
                  100000,
                )
          if (a.camera) cam.position.fromArray(opt.position)
          else
            cam.position
              .copy(center)
              .addScaledVector(
                new THREE.Vector3(...directions[view]).normalize(),
                span * 2,
              )
          cam.lookAt(opt.target ? new THREE.Vector3(...opt.target) : center)
        }
        cam.updateProjectionMatrix()
        const target =
          a.camera?.target ||
          (view === 'current' ? saved.camera.target : center.toArray())
        const camera = {
          position: cam.position.toArray(),
          target,
          projection: cam.isPerspectiveCamera ? 'perspective' : 'orthographic',
          span: cam.isOrthographicCamera
            ? (cam.top - cam.bottom) / cam.zoom
            : undefined,
          fov: cam.fov,
        }
        Canvas.withoutGizmos(() => r.render(Canvas.scene, cam))
        const i = frames.length
        if (sheet) {
          const x = (i % cols) * width,
            y = Math.floor(i / cols) * (height + 22)
          ctx.drawImage(r.domElement, x, y)
          ctx.fillStyle = '#202126'
          ctx.fillRect(x, y + height, width, 22)
          ctx.fillStyle = 'white'
          ctx.font = '13px sans-serif'
          ctx.fillText(
            view + (time == null ? '' : ' ' + time + 's'),
            x + 5,
            y + height + 16,
          )
        } else images.push(r.domElement.toDataURL().split(',')[1])
        frames.push({ view, time, camera })
      }
    if (sheet) images.push(canvas.toDataURL().split(',')[1])
    if (images.some((i) => !i)) fail('render_failed')
    return {
      images,
      frames,
      width: sheet ? canvas.width : width,
      height: sheet ? canvas.height : height,
    }
  } finally {
    Canvas.scene.background = background
    r.setPixelRatio(ratio)
    r.setSize(originalSize.x, originalSize.y, false)
    for (const [n, value] of visible) if (n.mesh) n.mesh.visible = value
    if (clip) restore(saved)
    v.render()
  }
}

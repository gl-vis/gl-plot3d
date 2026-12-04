'use strict'

var createCamera = require('./camera.js')
var createAxes   = require('gl-axes3d')
var axesRanges   = require('gl-axes3d/properties')
var createSpikes = require('gl-spikes3d')
var createSelect = require('gl-select-static')
var createFBO    = require('gl-fbo')
var drawTriangle = require('a-big-triangle')
var mouseChange  = require('mouse-change')
var perspective  = require('gl-mat4/perspective')
var ortho        = require('gl-mat4/ortho')
var createShader = require('./lib/shader')
var oit          = require('./lib/oit')
var isMobile = require('is-mobile')({ tablet: true, featureDetect: true })

module.exports = {
  createScene: createScene,
  createCamera: createCamera
}

function MouseSelect() {
  this.mouse          = [-1,-1]
  this.screen         = null
  this.distance       = Infinity
  this.index          = null
  this.dataCoordinate = null
  this.dataPosition   = null
  this.object         = null
  this.data           = null
}

function getContext(canvas, options) {
  var gl = null
  try {
    gl = canvas.getContext('webgl', options)
    if(!gl) {
      gl = canvas.getContext('experimental-webgl', options)
    }
  } catch(e) {
    return null
  }
  return gl
}

function roundUpPow10(x) {
  var y = Math.round(Math.log(Math.abs(x)) / Math.log(10))
  if(y < 0) {
    var base = Math.round(Math.pow(10, -y))
    return Math.ceil(x*base) / base
  } else if(y > 0) {
    var base = Math.round(Math.pow(10, y))
    return Math.ceil(x/base) * base
  }
  return Math.ceil(x)
}

function defaultBool(x) {
  if(typeof x === 'boolean') {
    return x
  }
  return true
}

function createScene(options) {
  oit.loadHooks()
  options = options || {}
  options.camera = options.camera || {}

  var canvas = options.canvas
  if(!canvas) {
    canvas = document.createElement('canvas')
    if(options.container) {
      var container = options.container
      container.appendChild(canvas)
    } else {
      document.body.appendChild(canvas)
    }
  }

  var gl = options.gl
  if(!gl) {
    if(options.glOptions) {
      isMobile = !!options.glOptions.preserveDrawingBuffer
    }

    gl = getContext(canvas,
      options.glOptions || {
        premultipliedAlpha: true,
        antialias: true,
        preserveDrawingBuffer: isMobile
      })
  }
  if(!gl) {
    throw new Error('webgl not supported')
  }

  //Initial bounds
  var bounds = options.bounds || [[-10,-10,-10], [10,10,10]]

  //Create selection
  var selection = new MouseSelect()

  //Accumulation buffer
  var accumBuffer = createFBO(gl,
    gl.drawingBufferWidth, gl.drawingBufferHeight, {
      preferFloat: !isMobile
    })

  var accumShader = createShader(gl)

  var isOrtho =
    (options.cameraObject && options.cameraObject._ortho === true) ||
    (options.camera.projection && options.camera.projection.type === 'orthographic') ||
    false

  //Create a camera
  var cameraOptions = {
    eye:     options.camera.eye     || [2,0,0],
    center:  options.camera.center  || [0,0,0],
    up:      options.camera.up      || [0,1,0],
    zoomMin: options.camera.zoomMax || 0.1,
    zoomMax: options.camera.zoomMin || 100,
    mode:    options.camera.mode    || 'turntable',
    _ortho:  isOrtho
  }

  //Create axes
  var axesOptions = options.axes || {}
  var axes = createAxes(gl, axesOptions)
  axes.enable = !axesOptions.disable

  //Create spikes
  var spikeOptions = options.spikes || {}
  var spikes = createSpikes(gl, spikeOptions)

  //Object list is empty initially
  var objects         = []
  var pickBufferIds   = []
  var pickBufferCount = []
  var pickBuffers     = []

  //Dirty flag, skip redraw if scene static
  var dirty       = true
  var pickDirty   = true

  var projection     = new Array(16)
  var model          = new Array(16)

  var cameraParams = {
    view:         null,
    projection:   projection,
    model:        model,
    _ortho:       false
  }

  var pickDirty = true

  var viewShape = [ gl.drawingBufferWidth, gl.drawingBufferHeight ]

  var camera = options.cameraObject || createCamera(canvas, cameraOptions)

  //Create scene object
  var scene = {
    gl:           gl,
    contextLost:  false,
    pixelRatio:   options.pixelRatio || 1,
    canvas:       canvas,
    selection:    selection,
    camera:       camera,
    axes:         axes,
    axesPixels:   null,
    spikes:       spikes,
    bounds:       bounds,
    objects:      objects,
    shape:        viewShape,
    aspect:       options.aspectRatio || [1,1,1],
    pickRadius:   options.pickRadius || 10,
    zNear:        options.zNear || 0.01,
    zFar:         options.zFar  || 1000,
    fovy:         options.fovy  || Math.PI/4,
    clearColor:   options.clearColor || [0,0,0,0],
    autoResize:   defaultBool(options.autoResize),
    autoBounds:   defaultBool(options.autoBounds),
    autoScale:    !!options.autoScale,
    autoCenter:   defaultBool(options.autoCenter),
    clipToBounds: defaultBool(options.clipToBounds),
    snapToData:   !!options.snapToData,
    onselect:     options.onselect || null,
    onrender:     options.onrender || null,
    onclick:      options.onclick  || null,
    cameraParams: cameraParams,
    oncontextloss: null,
    mouseListener: null,
    _stopped: false,

    getAspectratio: function() {
      return {
        x: this.aspect[0],
        y: this.aspect[1],
        z: this.aspect[2]
      }
    },

    setAspectratio: function(aspectratio) {
      this.aspect[0] = aspectratio.x
      this.aspect[1] = aspectratio.y
      this.aspect[2] = aspectratio.z
      pickDirty = true
    },

    setBounds: function(axisIndex, range) {
      this.bounds[0][axisIndex] = range.min
      this.bounds[1][axisIndex] = range.max
    },

    setClearColor: function(clearColor) {
      this.clearColor = clearColor
    },

    clearRGBA: function() {
      this.gl.clearColor(
        this.clearColor[0],
        this.clearColor[1],
        this.clearColor[2],
        this.clearColor[3]
      )

      this.gl.clear(
        this.gl.COLOR_BUFFER_BIT |
        this.gl.DEPTH_BUFFER_BIT
      )
    }
  }

  var pickShape = [ (gl.drawingBufferWidth/scene.pixelRatio)|0, (gl.drawingBufferHeight/scene.pixelRatio)|0 ]

  function resizeListener() {
    if(scene._stopped) {
      return
    }
    if(!scene.autoResize) {
      return
    }
    var parent = canvas.parentNode
    var width  = 1
    var height = 1
    if(parent && parent !== document.body) {
      width  = parent.clientWidth
      height = parent.clientHeight
    } else {
      width  = window.innerWidth
      height = window.innerHeight
    }
    var nextWidth  = Math.ceil(width  * scene.pixelRatio)|0
    var nextHeight = Math.ceil(height * scene.pixelRatio)|0
    if(nextWidth !== canvas.width || nextHeight !== canvas.height) {
      canvas.width   = nextWidth
      canvas.height  = nextHeight
      var style = canvas.style
      style.position = style.position || 'absolute'
      style.left     = '0px'
      style.top      = '0px'
      style.width    = width  + 'px'
      style.height   = height + 'px'
      dirty = true
    }
  }
  if(scene.autoResize) {
    resizeListener()
  }
  window.addEventListener('resize', resizeListener)

  function reallocPickIds() {
    var numObjs = objects.length
    var numPick = pickBuffers.length
    for(var i=0; i<numPick; ++i) {
      pickBufferCount[i] = 0
    }
    obj_loop:
    for(var i=0; i<numObjs; ++i) {
      var obj = objects[i]
      var pickCount = obj.pickSlots
      if(!pickCount) {
        pickBufferIds[i] = -1
        continue
      }
      for(var j=0; j<numPick; ++j) {
        if(pickBufferCount[j] + pickCount < 255) {
          pickBufferIds[i] = j
          obj.setPickBase(pickBufferCount[j]+1)
          pickBufferCount[j] += pickCount
          continue obj_loop
        }
      }
      //Create new pick buffer
      var nbuffer = createSelect(gl, viewShape)
      pickBufferIds[i] = numPick
      pickBuffers.push(nbuffer)
      pickBufferCount.push(pickCount)
      obj.setPickBase(1)
      numPick += 1
    }
    while(numPick > 0 && pickBufferCount[numPick-1] === 0) {
      pickBufferCount.pop()
      pickBuffers.pop().dispose()
    }
  }

  scene.update = function(options) {

    if(scene._stopped) {
      return
    }
    options = options || {}
    dirty = true
    pickDirty = true
  }

  scene.add = function(obj) {
    if(scene._stopped) {
      return
    }
    obj.axes = axes
    objects.push(obj)
    pickBufferIds.push(-1)
    dirty = true
    pickDirty = true
    reallocPickIds()
  }

  scene.remove = function(obj) {
    if(scene._stopped) {
      return
    }
    var idx = objects.indexOf(obj)
    if(idx < 0) {
      return
    }
    objects.splice(idx, 1)
    pickBufferIds.pop()
    dirty = true
    pickDirty = true
    reallocPickIds()
  }

  scene.dispose = function() {
    if(scene._stopped) {
      return
    }

    scene._stopped = true

    window.removeEventListener('resize', resizeListener)
    canvas.removeEventListener('webglcontextlost', checkContextLoss)
    scene.mouseListener.enabled = false

    if(scene.contextLost) {
      return
    }

    //Destroy objects
    axes.dispose()
    spikes.dispose()
    for(var i=0; i<objects.length; ++i) {
      objects[i].dispose()
    }

    //Clean up buffers
    oitRelease()
    if(oitState.composite) oitState.composite.shader.dispose()
    accumBuffer.dispose()
    for(var i=0; i<pickBuffers.length; ++i) {
      pickBuffers[i].dispose()
    }

    //Clean up shaders
    accumShader.dispose()

    //Release all references
    gl = null
    axes = null
    spikes = null
    objects = []
  }

  //Update mouse position
  scene._mouseRotating = false
  scene._prevButtons = 0

  scene.enableMouseListeners = function() {

    scene.mouseListener = mouseChange(canvas, function(buttons, x, y) {
      if(scene._stopped) {
        return
      }

      var numPick = pickBuffers.length
      var numObjs = objects.length
      var prevObj = selection.object

      selection.distance = Infinity
      selection.mouse[0] = x
      selection.mouse[1] = y
      selection.object = null
      selection.screen = null
      selection.dataCoordinate = selection.dataPosition = null

      var change = false

      if(buttons && scene._prevButtons) {
        scene._mouseRotating = true
      } else {
        if(scene._mouseRotating) {
          pickDirty = true
        }
        scene._mouseRotating = false

        for(var i=0; i<numPick; ++i) {
          var result = pickBuffers[i].query(x, pickShape[1] - y - 1, scene.pickRadius)
          if(result) {
            if(result.distance > selection.distance) {
              continue
            }
            for(var j=0; j<numObjs; ++j) {
              var obj = objects[j]
              if(pickBufferIds[j] !== i) {
                continue
              }
              var objPick = obj.pick(result)
              if(objPick) {
                selection.buttons        = buttons
                selection.screen         = result.coord
                selection.distance       = result.distance
                selection.object         = obj
                selection.index          = objPick.distance
                selection.dataPosition   = objPick.position
                selection.dataCoordinate = objPick.dataCoordinate
                selection.data           = objPick
                change = true
              }
            }
          }
        }
      }

      if(prevObj && prevObj !== selection.object) {
        if(prevObj.highlight) {
          prevObj.highlight(null)
        }
        dirty = true
      }
      if(selection.object) {
        if(selection.object.highlight) {
          selection.object.highlight(selection.data)
        }
        dirty = true
      }

      change = change || (selection.object !== prevObj)
      if(change && scene.onselect) {
        scene.onselect(selection)
      }

      if((buttons & 1) && !(scene._prevButtons & 1) && scene.onclick) {
        scene.onclick(selection)
      }
      scene._prevButtons = buttons
    })
  }

  function checkContextLoss() {
    if(scene.contextLost) {
      return true
    }
    if(gl.isContextLost()) {
      scene.contextLost = true
      scene.mouseListener.enabled = false
      scene.selection.object = null
      if(scene.oncontextloss) {
        scene.oncontextloss()
      }
    }
  }

  canvas.addEventListener('webglcontextlost', checkContextLoss)

  //Render the scene for mouse picking
  function renderPick() {
    if(checkContextLoss()) {
      return
    }

    gl.colorMask(true, true, true, true)
    gl.depthMask(true)
    gl.disable(gl.BLEND)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)

    var numObjs = objects.length
    var numPick = pickBuffers.length
    for(var j=0; j<numPick; ++j) {
      var buf = pickBuffers[j]
      buf.shape = pickShape
      buf.begin()
      for(var i=0; i<numObjs; ++i) {
        if(pickBufferIds[i] !== j) {
          continue
        }
        var obj = objects[i]
        if(obj.drawPick) {
          obj.pixelRatio = 1
          obj.drawPick(cameraParams)
        }
      }
      buf.end()
    }
  }

  var nBounds = [
    [ Infinity, Infinity, Infinity],
    [-Infinity,-Infinity,-Infinity]]

  var prevBounds = [nBounds[0].slice(), nBounds[1].slice()]

  // ---- order independent transparency: state, status and rendering (see oitProbe and friends above) ----
  var oitState = {
    mode: 'off',       // requested: 'off' | 'auto'
    cfg: null,         // chosen configuration, or null (legacy)
    reason: null,
    targets: null,
    composite: null,
    statusKey: ''
  }

  var OIT_NONE = {mode: 'none', variant: null, tier: 4, reason: 'no-transparent', format: null, mrt: false, nodes: 0, passes: 1, mixed: false, targetBytes: 0}
  scene.oit = OIT_NONE
  scene.onoitstatus = null

  scene.getOITStatus = function() {
    return scene.oit
  }

  function oitSetStatus(st) {
    var key = JSON.stringify(st)
    scene.oit = st
    if(key !== oitState.statusKey) {
      oitState.statusKey = key
      if(typeof scene.onoitstatus === 'function') {
        try { scene.onoitstatus(st) } catch(e) { /* a listener must not break rendering */ }
      }
    }
  }

  function oitRelease() {
    if(oitState.targets) {
      if(!scene.contextLost) oit.freeTargets(gl, oitState.targets)
      oitState.targets = null
    }
  }

  // mode: 'off' | 'auto'
  scene.setOIT = function(mode) {
    oit.loadHooks()
    oitRelease()
    oitState.cfg = null
    oitState.reason = null
    oitState.mode = mode || 'off'
    oitState.failedSize = null
    dirty = true
  }

  // forget the cached probe and configuration (used after changing the test hooks)
  scene.resetOIT = function() {
    oit.loadHooks()
    oitRelease()
    for(var i = oit.probeCache.length - 1; i >= 0; --i) {
      if(oit.probeCache[i].gl === gl) oit.probeCache.splice(i, 1)
    }
    oitState.cfg = null
    oitState.failedSize = null
    dirty = true
  }

  // Decide the configuration for the requested mode and the probed capabilities.
  function oitConfigure() {
    var caps = oit.probe(gl)
    if(!caps.ok) return {cfg: null, reason: caps.reason}
    var name = oit.hooks().variant || 'D16'
    var v = oit.OIT_VARIANTS[name] || oit.OIT_VARIANTS.D16
    var cfg = {variant: name, K: v.K, anchored: v.anchored, accFmt: caps.accFmt, tauFmt: caps.tauFmt, caps: caps, notes: []}
    cfg.mm = oit.ext(gl, 'EXT_blend_minmax')
    cfg.db = oit.ext(gl, 'WEBGL_draw_buffers')
    // anchor in 16 bit floats unless asked otherwise (memory); test hook anchorF32
    cfg.anchorFmt = oit.hooks().anchorF32 ? cfg.accFmt : (caps.anchorOK.f16 ? 'f16' : cfg.accFmt)
    cfg.reuse = !oit.hooks().noReuse
    if(cfg.anchored && !caps.anchorOK[cfg.anchorFmt]) {
      cfg.anchored = false
      cfg.notes.push('no-minmax-anchor')
      cfg.variant = 'D2-' + cfg.K
    }
    cfg.mrt = !!(caps.mrtOK && cfg.db && caps.maxDraw >= cfg.K / 4)
    cfg.tier = !cfg.mrt ? 3 : (cfg.accFmt === 'f32' ? 1 : 2)
    var nT = cfg.K / 4
    cfg.passes = (cfg.anchored ? 1 : 0) + (cfg.mrt ? 1 : nT) + 1
    return {cfg: cfg, reason: cfg.notes.length ? cfg.notes.join(',') : null}
  }

  var OIT_LEGACY = function(reason, mixed) {
    return {mode: 'legacy', variant: null, tier: 4, reason: reason, format: null, mrt: false, nodes: 0, passes: 1, mixed: !!mixed, targetBytes: 0}
  }

  // Returns true if this frame's transparent OIT objects should use the OIT passes.
  function oitPrepare(width, height) {
    if(oitState.mode === 'off') {
      oitSetStatus(OIT_LEGACY('off'))
      return false
    }
    if(!oitState.cfg && !oitState.reason) {
      var c = oitConfigure()
      oitState.cfg = c.cfg
      oitState.reason = c.reason
      // the probe leaves GL state behind; put the opaque pass state back
      oitRestoreState(width, height)
    }
    var cfg = oitState.cfg
    if(!cfg) {
      oitSetStatus(OIT_LEGACY(oitState.reason))
      return false
    }
    var T = oitState.targets
    var sizeKey = width + 'x' + height
    if(!T && oitState.failedSize === sizeKey) {
      oitSetStatus(OIT_LEGACY('alloc-failed'))
      return false
    }
    if(!T || T.w !== width || T.h !== height) {
      oitRelease()
      try {
        oitState.targets = oit.allocTargets(gl, cfg.caps, cfg, width, height, accumBuffer)
      } catch(e) {
        // no MRT, then give up for this size
        if(cfg.mrt) {
          cfg.mrt = false
          cfg.tier = 3
          cfg.passes = (cfg.anchored ? 1 : 0) + cfg.K / 4 + 1
          cfg.notes.push('mrt-alloc-failed')
          try {
            oitState.targets = oit.allocTargets(gl, cfg.caps, cfg, width, height, accumBuffer)
          } catch(e2) {
            oitState.targets = null
          }
        }
        if(!oitState.targets) {
          oitRestoreState(width, height)
          oitState.failedSize = sizeKey
          oitSetStatus(OIT_LEGACY('alloc-failed'))
          return false
        }
      }
      oitRestoreState(width, height)
      if(cfg.accFmt && !cfg.formatStr) {
        cfg.formatStr = 'acc=' + cfg.accFmt + ',tau=' + cfg.tauFmt + (cfg.anchored ? ',anchor=' + cfg.anchorFmt : '') + (cfg.reuse ? ',shared=accumBuffer' : '')
      }
    }
    oitSetStatus({
      mode: cfg.anchored ? 'D' : 'D2',
      variant: cfg.variant,
      tier: cfg.tier,
      reason: cfg.notes.length ? cfg.notes.join(',') : null,
      format: cfg.formatStr,
      mrt: cfg.mrt,
      nodes: cfg.K,
      passes: cfg.passes,
      mixed: !!oitState.mixed,
      targetBytes: oitState.targets.bytes,
      reusedBytes: oitState.targets.reusedBytes
    })
    return true
  }

  function oitRestoreState(width, height) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    gl.disable(gl.BLEND)
    gl.blendEquation(gl.FUNC_ADD)
    gl.colorMask(true, true, true, true)
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.disable(gl.CULL_FACE)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, null)
  }

  function oitDrawObjs(objs, ctx) {
    for(var i = 0; i < objs.length; ++i) {
      objs[i].drawOIT(cameraParams, ctx)
    }
  }

  function renderOIT(objs, width, height) {
    var cfg = oitState.cfg
    var T = oitState.targets
    var db = cfg.db
    var nT = cfg.K / 4
    var t
    var ext = oit.depthExtent(objs, cameraParams, scene.bounds)
    var ctx = {
      pass: 0, K: cfg.K, anchored: cfg.anchored, mrt: cfg.mrt, group: 0,
      map: [ext.min, ext.inv], invSize: [1 / width, 1 / height],
      anchorUnit: 0, tauUnit: 1
    }
    var depthFbo = cfg.anchored ? T.anchorFbo : T.tauFbo[0]
    if(T.resync) T.resync()

    gl.viewport(0, 0, width, height)

    oit.timerBegin(gl, 'depth')
    //1. depth of the opaque objects (as the legacy pre-pass does), into the shared depth buffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, depthFbo)
    gl.enable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.colorMask(false, false, false, false)
    gl.depthMask(true)
    gl.depthFunc(gl.LESS)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    if(axes.enable && axes.isTransparent()) {
      axes.drawTransparent(cameraParams)
    }
    for(var i = 0; i < numObjsNow(); ++i) {
      var o = objects[i]
      if(o.isOpaque && o.isOpaque()) o.draw(cameraParams)
    }

    gl.colorMask(true, true, true, true)
    gl.depthMask(false)
    gl.enable(gl.BLEND)

    //2. anchor: nearest transparent depth per pixel (MIN blending)
    oit.timerBegin(gl, 'anchor')
    if(cfg.anchored) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.anchorFbo)
      gl.clearColor(1000, 1000, 1000, 1000)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.blendEquation(cfg.mm.MIN_EXT)
      gl.blendFunc(gl.ONE, gl.ONE)
      ctx.pass = 0
      oitDrawObjs(objs, ctx)
      gl.blendEquation(gl.FUNC_ADD)
    }

    //3. optical depth tau = -ln(1-alpha), tent-splatted into K nodes
    oit.timerBegin(gl, 'tau')
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.clearColor(0, 0, 0, 0)
    if(cfg.anchored) {
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, T.anchorTex)
    }
    ctx.pass = 1
    if(cfg.mrt) {
      var list = []
      for(t = 0; t < nT; ++t) list.push(db.COLOR_ATTACHMENT0_WEBGL + t)
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.tauFbo[0])
      db.drawBuffersWEBGL(list)
      gl.clear(gl.COLOR_BUFFER_BIT)
      oitDrawObjs(objs, ctx)
    } else {
      for(t = 0; t < nT; ++t) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, T.tauFbo[t])
        gl.clear(gl.COLOR_BUFFER_BIT)
        ctx.group = t
        oitDrawObjs(objs, ctx)
      }
      ctx.group = 0
    }

    //4. colour weighted by the transmittance in front of each fragment, accumulated
    oit.timerBegin(gl, 'colour')
    for(t = 0; t < nT; ++t) {
      gl.activeTexture(gl.TEXTURE1 + t)
      gl.bindTexture(gl.TEXTURE_2D, T.tauTex[t])
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.accFbo)
    gl.clear(gl.COLOR_BUFFER_BIT)
    ctx.pass = 2
    oitDrawObjs(objs, ctx)

    //5. composite over the screen: normalise, apply the exact coverage 1 - exp(-sum tau)
    oit.timerBegin(gl, 'composite')
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.disable(gl.DEPTH_TEST)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    if(!oitState.composite || oitState.composite.K !== cfg.K) {
      if(oitState.composite) oitState.composite.shader.dispose()
      oitState.composite = {
        K: cfg.K,
        shader: oit.createGLShader(gl, oit.VERT, oit.compositeSrc(cfg.K), null, [{name: 'position', type: 'vec2'}])
      }
    }
    var cs = oitState.composite.shader
    cs.bind()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, T.accTex)
    cs.uniforms.oitAcc = 0
    cs.uniforms.oitInvSize = ctx.invSize
    for(t = 0; t < nT; ++t) cs.uniforms['oitTau' + t] = 1 + t
    drawTriangle(gl)

    for(t = nT; t >= 0; --t) {
      gl.activeTexture(gl.TEXTURE0 + t)
      gl.bindTexture(gl.TEXTURE_2D, null)
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.disable(gl.BLEND)
    oit.timerEnd(gl)
  }

  function numObjsNow() {
    return objects.length
  }

  function redraw() {
    if(checkContextLoss()) {
      return
    }

    resizeListener()

    //Tick camera
    var cameraMoved = scene.camera.tick()
    cameraParams.view = scene.camera.matrix
    dirty     = dirty || cameraMoved
    pickDirty = pickDirty || cameraMoved

      //Set pixel ratio
    axes.pixelRatio   = scene.pixelRatio
    spikes.pixelRatio = scene.pixelRatio

    //Check if any objects changed, recalculate bounds
    var numObjs = objects.length
    var lo = nBounds[0]
    var hi = nBounds[1]
    lo[0] = lo[1] = lo[2] =  Infinity
    hi[0] = hi[1] = hi[2] = -Infinity
    for(var i=0; i<numObjs; ++i) {
      var obj = objects[i]

      //Set the axes properties for each object
      obj.pixelRatio = scene.pixelRatio
      obj.axes = scene.axes

      dirty = dirty || !!obj.dirty
      pickDirty = pickDirty || !!obj.dirty
      var obb = obj.bounds
      if(obb) {
        var olo = obb[0]
        var ohi = obb[1]
        for(var j=0; j<3; ++j) {
          lo[j] = Math.min(lo[j], olo[j])
          hi[j] = Math.max(hi[j], ohi[j])
        }
      }
    }

    //Recalculate bounds
    var bounds = scene.bounds
    if(scene.autoBounds) {
      for(var j=0; j<3; ++j) {
        if(hi[j] < lo[j]) {
          lo[j] = -1
          hi[j] = 1
        } else {
          if(lo[j] === hi[j]) {
            lo[j] -= 1
            hi[j] += 1
          }
          var padding = 0.05 * (hi[j] - lo[j])
          lo[j] = lo[j] - padding
          hi[j] = hi[j] + padding
        }
        bounds[0][j] = lo[j]
        bounds[1][j] = hi[j]
      }
    }

    var boundsChanged = false
    for(var j=0; j<3; ++j) {
        boundsChanged = boundsChanged ||
            (prevBounds[0][j] !== bounds[0][j])  ||
            (prevBounds[1][j] !== bounds[1][j])
        prevBounds[0][j] = bounds[0][j]
        prevBounds[1][j] = bounds[1][j]
    }

    //Recalculate bounds
    pickDirty = pickDirty || boundsChanged
    dirty = dirty || boundsChanged

    if(!dirty) {
      return
    }

    if(boundsChanged) {
      var tickSpacing = [0,0,0]
      for(var i=0; i<3; ++i) {
        tickSpacing[i] = roundUpPow10((bounds[1][i]-bounds[0][i]) / 10.0)
      }
      if(axes.autoTicks) {
        axes.update({
          bounds: bounds,
          tickSpacing: tickSpacing
        })
      } else {
        axes.update({
          bounds: bounds
        })
      }
    }

    //Get scene
    var width  = gl.drawingBufferWidth
    var height = gl.drawingBufferHeight
    viewShape[0] = width
    viewShape[1] = height
    pickShape[0] = Math.max(width/scene.pixelRatio, 1)|0
    pickShape[1] = Math.max(height/scene.pixelRatio, 1)|0

    //Compute camera parameters
    calcCameraParams(scene, isOrtho)

    //Apply axes/clip bounds
    for(var i=0; i<numObjs; ++i) {
      var obj = objects[i]

      //Set axes bounds
      obj.axesBounds = bounds

      //Set clip bounds
      if(scene.clipToBounds) {
        obj.clipBounds = bounds
      }
    }
    //Set spike parameters
    if(selection.object) {
      if(scene.snapToData) {
        spikes.position = selection.dataCoordinate
      } else {
        spikes.position = selection.dataPosition
      }
      spikes.bounds = bounds
    }

    //If state changed, then redraw pick buffers
    if(pickDirty) {
      pickDirty = false
      renderPick()
    }

    //Recalculate pixel data
    scene.axesPixels = axesRanges(scene.axes, cameraParams, width, height)

    //Call render callback
    if(scene.onrender) {
      scene.onrender()
    }

    //Read value
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)

    //General strategy: 3 steps
    //  1. render non-transparent objects
    //  2. accumulate transparent objects into separate fbo
    //  3. composite final scene

    //Clear FBO
    scene.clearRGBA()

    gl.depthMask(true)
    gl.colorMask(true, true, true, true)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)  //most visualization surfaces are 2 sided

    //Render opaque pass
    var hasTransparent = false
    if(axes.enable) {
      hasTransparent = hasTransparent || axes.isTransparent()
      axes.draw(cameraParams)
    }
    spikes.axes = axes
    if(selection.object) {
      spikes.draw(cameraParams)
    }

    gl.disable(gl.CULL_FACE)  //most visualization surfaces are 2 sided

    for(var i=0; i<numObjs; ++i) {
      var obj = objects[i]
      obj.axes = axes
      obj.pixelRatio = scene.pixelRatio
      if(obj.isOpaque && obj.isOpaque()) {
        obj.draw(cameraParams)
      }
      if(obj.isTransparent && obj.isTransparent()) {
        hasTransparent = true
      }
    }

    if(hasTransparent) {
      // objects that can draw order independently are split off
      var oitObjs = []
      var legacyObjs = false
      for(var i=0; i<numObjs; ++i) {
        var obj = objects[i]
        if(obj.isTransparent && obj.isTransparent()) {
          if(obj.drawOIT) {
            oitObjs.push(obj)
          } else {
            legacyObjs = true
          }
        }
      }
      var oitUse = false
      oitState.mixed = legacyObjs || axes.isTransparent()
      if(oitObjs.length > 0) {
        oitUse = oitPrepare(width, height)
      } else {
        oitSetStatus(OIT_LEGACY(oitState.mode === 'off' ? 'off' : 'no-oit-objects'))
      }

      if(!oitUse || legacyObjs || axes.isTransparent()) {
      //Render transparent pass
      accumBuffer.shape = viewShape
      accumBuffer.bind()
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.colorMask(false, false, false, false)
      gl.depthMask(true)
      gl.depthFunc(gl.LESS)

      //Render forward facing objects
      if(axes.enable && axes.isTransparent()) {
        axes.drawTransparent(cameraParams)
      }
      for(var i=0; i<numObjs; ++i) {
        var obj = objects[i]
        if(obj.isOpaque && obj.isOpaque()) {
          obj.draw(cameraParams)
        }
      }

      //Render transparent pass
      gl.enable(gl.BLEND)
      gl.blendEquation(gl.FUNC_ADD)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.colorMask(true, true, true, true)
      gl.depthMask(false)
      gl.clearColor(0,0,0,0)
      gl.clear(gl.COLOR_BUFFER_BIT)

      if(axes.isTransparent()) {
        axes.drawTransparent(cameraParams)
      }

      for(var i=0; i<numObjs; ++i) {
        var obj = objects[i]
        if(obj.isTransparent && obj.isTransparent() && !(oitUse && obj.drawOIT)) {
          obj.drawTransparent(cameraParams)
        }
      }

      //Unbind framebuffer
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)

      //Draw composite pass
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.disable(gl.DEPTH_TEST)
      accumShader.bind()
      accumBuffer.color[0].bind(0)
      accumShader.uniforms.accumBuffer = 0
      drawTriangle(gl)

      //Turn off blending
      gl.disable(gl.BLEND)
      }

      if(oitUse) {
        renderOIT(oitObjs, width, height)
      } else {
        oitRelease()
      }
    } else if(scene.oit !== OIT_NONE) {
      oitRelease()
      oitSetStatus(OIT_NONE)
    }

    //Clear dirty flags
    dirty = false
    for(var i=0; i<numObjs; ++i) {
      objects[i].dirty = false
    }
  }

  //Draw the whole scene
  function render() {
    if(scene._stopped || scene.contextLost) {
      return
    }
    // this order is important: ios safari sometimes has sync raf
    redraw()
    requestAnimationFrame(render)
  }

  scene.enableMouseListeners()
  render()

  //Force redraw of whole scene
  scene.redraw = function() {
    if(scene._stopped) {
      return
    }
    dirty = true
    redraw()
  }

  return scene
}

function calcCameraParams(scene, isOrtho) {
  var bounds = scene.bounds
  var cameraParams = scene.cameraParams
  var projection = cameraParams.projection
  var model = cameraParams.model

  var width = scene.gl.drawingBufferWidth
  var height = scene.gl.drawingBufferHeight
  var zNear = scene.zNear
  var zFar = scene.zFar
  var fovy = scene.fovy

  var r = width / height

  if(isOrtho) {
    ortho(projection,
      -r,
      r,
      -1,
      1,
      zNear,
      zFar
    )
    cameraParams._ortho = true
  } else {
    perspective(projection,
      fovy,
      r,
      zNear,
      zFar
    )
    cameraParams._ortho = false
  }

  //Compute model matrix
  for(var i=0; i<16; ++i) {
    model[i] = 0
  }
  model[15] = 1

  var maxS = 0
  for(var i=0; i<3; ++i) {
    maxS = Math.max(maxS, bounds[1][i] - bounds[0][i])
  }

  for(var i=0; i<3; ++i) {
    if(scene.autoScale) {
      model[5*i] = scene.aspect[i] / (bounds[1][i] - bounds[0][i])
    } else {
      model[5*i] = 1 / maxS
    }
    if(scene.autoCenter) {
      model[12+i] = -model[5*i] * 0.5 * (bounds[0][i] + bounds[1][i])
    }
  }
}


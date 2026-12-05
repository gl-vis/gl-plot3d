'use strict'

// Order independent transparency for the transparent objects of a scene.
//
// Each transparent fragment adds its optical depth, -log(1 - alpha), to 16 depth nodes of its pixel.
// A second pass weights its color by the transmittance of the nodes in front of it. Every pass blends
// by addition (the anchor by MIN), so the picture does not depend on the order of the draw calls.
//
//   depth          the opaque objects, into the depth buffer of the targets
//   anchor         the nearest transparent depth of each pixel, where its nodes start (needs MIN blending;
//                  without it the nodes span the depth extent of the transparent objects)
//   optical depth  16 nodes in 4 RGBA float textures: one pass with multiple render targets, else 4
//   color          each fragment weighted by the transmittance in front of it
//   composite      over the frame, with the coverage 1 - exp(-total optical depth)
//
// An object takes part if it has a drawOIT(camera, context) method. The README describes the context.

var glslify      = require('glslify')
var createShader = require('gl-shader')
var drawTriangle = require('a-big-triangle')

var vertSrc      = glslify('./vertex.glsl')
var compositeSrc = glslify('./oit-composite.glsl')
var probeDrawSrc = glslify('./oit-probe-draw.glsl')
var probeMRTSrc  = glslify('./oit-probe-mrt.glsl')
var probeReadSrc = glslify('./oit-probe-read.glsl')

module.exports = createOIT

var NODES       = 16
var TEXTURES    = NODES / 4
var ATTRIBUTES  = [{name: 'position', type: 'vec2'}]
var STATUS_KEYS = ['active', 'reason', 'anchored', 'mrt', 'nodes', 'passes', 'format', 'mixed', 'bytes']

function flushErrors(gl) {
  while(gl.getError() !== gl.NO_ERROR) {}
}

function makeTexture(gl, width, height, type) {
  var texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, type, null)
  return texture
}

function bytesPerPixel(format) {
  return format === 'float32' ? 16 : 8
}

//Size of the render targets of a configuration: 4 optical depth textures, the anchor, a 16 bit depth buffer,
//and the accumulation unless the scene shares a texture for it
function targetBytes(config, width, height, shared) {
  return width * height * (
    TEXTURES * bytesPerPixel(config.depthFormat) +
    (shared ? 0 : bytesPerPixel(config.format)) +
    (config.anchored ? bytesPerPixel(config.anchorFormat) : 0) +
    2)
}

//Capability probe: what one float type does on this context, tested on a 2x2 target

function close(pixel, want) {
  for(var i=0; i<4; ++i) {
    if(Math.abs(pixel[i] - want[i]) > 4) {
      return false
    }
  }
  return true
}

//Reads a float texture through a pass that scales it into an RGBA8 target
function readTexture(p, texture, scale) {
  var gl = p.gl
  gl.bindFramebuffer(gl.FRAMEBUFFER, p.readFbo)
  gl.viewport(0, 0, 2, 2)
  gl.disable(gl.BLEND)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  p.read.bind()
  p.read.uniforms.tex = 0
  p.read.uniforms.scale = scale
  drawTriangle(gl)
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p.pixel)
  return p.pixel
}

function bindTarget(p) {
  var gl = p.gl
  gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo)
  gl.viewport(0, 0, 2, 2)
}

//Additive blending keeps values above 1 and sums three draws
function testAdd(p) {
  var gl = p.gl
  bindTarget(p)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.enable(gl.BLEND)
  gl.blendEquation(gl.FUNC_ADD)
  gl.blendFunc(gl.ONE, gl.ONE)
  p.draw.bind()
  p.draw.uniforms.v = 0.75
  for(var i=0; i<3; ++i) {
    drawTriangle(gl)
  }
  return close(readTexture(p, p.texA, [0.25, 0.125, 0.5, 0.25]), [143, 143, 96, 191]) &&
    gl.getError() === gl.NO_ERROR
}

//Clear values above 1 are kept (the anchor is cleared to a large depth)
function testClear(p) {
  var gl = p.gl
  bindTarget(p)
  gl.clearColor(5, 5, 5, 5)
  gl.clear(gl.COLOR_BUFFER_BIT)
  return close(readTexture(p, p.texA, [0.125, 0.125, 0.125, 0.125]), [159, 159, 159, 159])
}

//MIN blending (the anchor)
function testMin(p, minmax) {
  var gl = p.gl
  bindTarget(p)
  gl.enable(gl.BLEND)
  gl.blendEquation(minmax.MIN_EXT)
  gl.blendFunc(gl.ONE, gl.ONE)
  p.draw.bind()
  p.draw.uniforms.v = 0.7
  drawTriangle(gl)
  p.draw.uniforms.v = 0.3
  drawTriangle(gl)
  p.draw.uniforms.v = 0.9
  drawTriangle(gl)
  gl.blendEquation(gl.FUNC_ADD)
  return close(readTexture(p, p.texA, [1, 0.5, 1, 1]), [77, 77, 26, 255]) &&
    gl.getError() === gl.NO_ERROR
}

//Two color attachments written by one draw
function testMRT(p, drawBuffers) {
  var gl = p.gl
  if(gl.getParameter(drawBuffers.MAX_DRAW_BUFFERS_WEBGL) < 2) {
    return false
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, p.fboMRT)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p.texA, 0)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, drawBuffers.COLOR_ATTACHMENT1_WEBGL, gl.TEXTURE_2D, p.texB, 0)
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    return false
  }
  p.drawMRT = createShader(gl, vertSrc, probeMRTSrc, null, ATTRIBUTES)
  drawBuffers.drawBuffersWEBGL([drawBuffers.COLOR_ATTACHMENT0_WEBGL, drawBuffers.COLOR_ATTACHMENT1_WEBGL])
  gl.viewport(0, 0, 2, 2)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE)
  p.drawMRT.bind()
  drawTriangle(gl)
  drawTriangle(gl)
  var first = close(readTexture(p, p.texA, [0.5, 0.5, 0.5, 0.5]), [128, 128, 128, 128])
  var second = close(readTexture(p, p.texB, [0.5, 0.5, 0.5, 0.5]), [64, 64, 64, 64])
  return first && second && gl.getError() === gl.NO_ERROR
}

function disposeProbe(p) {
  var gl = p.gl
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindTexture(gl.TEXTURE_2D, null)
  gl.disable(gl.BLEND)
  gl.blendEquation(gl.FUNC_ADD)
  gl.deleteFramebuffer(p.fbo)
  gl.deleteFramebuffer(p.fboMRT)
  gl.deleteFramebuffer(p.readFbo)
  gl.deleteTexture(p.texA)
  gl.deleteTexture(p.texB)
  gl.deleteTexture(p.texRead)
  if(p.read) {
    p.read.dispose()
  }
  if(p.draw) {
    p.draw.dispose()
  }
  if(p.drawMRT) {
    p.drawMRT.dispose()
  }
}

//Renders to a 2x2 target of one float type and blends on it. A step that fails or throws counts as missing.
function testFormat(gl, type, minmax, drawBuffers) {
  var result = {complete: false, add: false, clear: false, min: false, mrt: false}
  var p = {
    gl:      gl,
    pixel:   new Uint8Array(4),
    fbo:     gl.createFramebuffer(),
    fboMRT:  gl.createFramebuffer(),
    readFbo: gl.createFramebuffer(),
    texA:    makeTexture(gl, 2, 2, type),
    texB:    makeTexture(gl, 2, 2, type),
    texRead: makeTexture(gl, 2, 2, gl.UNSIGNED_BYTE),
    read:    null,
    draw:    null,
    drawMRT: null
  }
  try {
    flushErrors(gl)
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.readFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p.texRead, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, p.texA, 0)
    result.complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
    if(result.complete) {
      p.read = createShader(gl, vertSrc, probeReadSrc, null, ATTRIBUTES)
      p.draw = createShader(gl, vertSrc, probeDrawSrc, null, ATTRIBUTES)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.CULL_FACE)
      gl.colorMask(true, true, true, true)
      gl.depthMask(false)
      result.add = testAdd(p)
      result.clear = testClear(p)
      if(minmax) {
        result.min = testMin(p, minmax)
      }
      if(drawBuffers) {
        result.mrt = testMRT(p, drawBuffers)
      }
    }
  } catch(e) {
  } finally {
    disposeProbe(p)
    flushErrors(gl)
  }
  return result
}

//What the context can do. extension(name) returns a WebGL extension or null.
//caps.reason tells why the passes cannot run, or is null.
function probe(gl, extension) {
  var caps = {
    reason:      null,
    format:      null,
    depthFormat: null,
    anchor:      {float16: false, float32: false},
    mrt:         false,
    types:       {float16: 0, float32: gl.FLOAT},
    minmax:      null,
    drawBuffers: null
  }
  if(typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) {
    caps.reason = 'webgl2-context'
    return caps
  }
  var highp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)
  if(!highp || !highp.precision) {
    caps.reason = 'no-highp-fragment'
    return caps
  }
  if(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < TEXTURES + 2) {
    caps.reason = 'few-texture-units'
    return caps
  }
  var minmax = caps.minmax = extension('EXT_blend_minmax')
  var drawBuffers = caps.drawBuffers = extension('WEBGL_draw_buffers')
  var halfTexture = extension('OES_texture_half_float')
  var halfTarget = extension('EXT_color_buffer_half_float')
  var floatTexture = extension('OES_texture_float')
  var floatTarget = extension('WEBGL_color_buffer_float')
  extension('EXT_float_blend')

  var test16 = null
  var test32 = null
  try {
    if(halfTexture && halfTarget) {
      caps.types.float16 = halfTexture.HALF_FLOAT_OES
      test16 = testFormat(gl, halfTexture.HALF_FLOAT_OES, minmax, drawBuffers)
    }
    if(floatTexture && floatTarget) {
      test32 = testFormat(gl, gl.FLOAT, minmax, drawBuffers)
    }
  } catch(e) {
    caps.reason = 'probe-failed'
    return caps
  }
  var ok16 = !!(test16 && test16.add)
  var ok32 = !!(test32 && test32.add && test32.clear)
  if(!ok16 && !ok32) {
    var complete = (test16 && test16.complete) || (test32 && test32.complete)
    caps.reason = complete ? 'no-float-blend' : 'no-float-target'
    return caps
  }
  //The accumulation in 32 bit floats when they blend. The optical depth is safe in 16 bit floats.
  caps.format = ok32 ? 'float32' : 'float16'
  caps.depthFormat = ok16 ? 'float16' : 'float32'
  caps.anchor.float16 = !!(ok16 && test16.min && test16.clear)
  caps.anchor.float32 = !!(ok32 && test32.min)
  var maxDraw = drawBuffers ? Math.min(
    gl.getParameter(drawBuffers.MAX_DRAW_BUFFERS_WEBGL),
    gl.getParameter(drawBuffers.MAX_COLOR_ATTACHMENTS_WEBGL)) : 1
  caps.mrt = !!((ok16 ? test16 : test32).mrt && maxDraw >= TEXTURES)
  return caps
}

//Render targets

function freeTargets(gl, targets) {
  var i
  gl.deleteFramebuffer(targets.anchorFbo)
  gl.deleteTexture(targets.anchor)
  for(i=0; i<targets.opticalDepthFbo.length; ++i) {
    gl.deleteFramebuffer(targets.opticalDepthFbo[i])
  }
  for(i=0; i<targets.opticalDepth.length; ++i) {
    gl.deleteTexture(targets.opticalDepth[i])
  }
  gl.deleteFramebuffer(targets.accumulationFbo)
  if(!targets.shared) {
    gl.deleteTexture(targets.accumulation)
  }
  gl.deleteRenderbuffer(targets.depth)
}

function unbindTargets(gl) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindRenderbuffer(gl.RENDERBUFFER, null)
  gl.bindTexture(gl.TEXTURE_2D, null)
}

//Allocates the render targets of a configuration. All of them share one depth buffer. shared is a texture
//of this size to accumulate into, or null. Throws on failure.
function allocTargets(gl, caps, config, width, height, shared) {
  var drawBuffers = caps.drawBuffers
  var targets = {
    width:           width,
    height:          height,
    depth:           null,
    anchor:          null,
    anchorFbo:       null,
    opticalDepth:    [],
    opticalDepthFbo: [],
    accumulation:    null,
    accumulationFbo: null,
    shared:          !!shared,
    attachments:     []
  }
  function framebuffer(texture) {
    var fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, targets.depth)
    return fbo
  }
  function check() {
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('gl-plot3d: incomplete framebuffer')
    }
  }
  var i
  try {
    flushErrors(gl)
    targets.depth = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, targets.depth)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height)

    if(config.anchored) {
      targets.anchor = makeTexture(gl, width, height, caps.types[config.anchorFormat])
      targets.anchorFbo = framebuffer(targets.anchor)
      check()
    }

    for(i=0; i<TEXTURES; ++i) {
      targets.opticalDepth.push(makeTexture(gl, width, height, caps.types[config.depthFormat]))
    }
    if(config.mrt) {
      targets.opticalDepthFbo.push(framebuffer(targets.opticalDepth[0]))
      targets.attachments.push(drawBuffers.COLOR_ATTACHMENT0_WEBGL)
      for(i=1; i<TEXTURES; ++i) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, drawBuffers.COLOR_ATTACHMENT0_WEBGL + i, gl.TEXTURE_2D, targets.opticalDepth[i], 0)
        targets.attachments.push(drawBuffers.COLOR_ATTACHMENT0_WEBGL + i)
      }
      check()
    } else {
      for(i=0; i<TEXTURES; ++i) {
        targets.opticalDepthFbo.push(framebuffer(targets.opticalDepth[i]))
        check()
      }
    }

    targets.accumulation = shared || makeTexture(gl, width, height, caps.types[config.format])
    targets.accumulationFbo = framebuffer(targets.accumulation)
    check()

    if(gl.getError() !== gl.NO_ERROR) {
      throw new Error('gl-plot3d: cannot allocate render targets')
    }
  } catch(e) {
    freeTargets(gl, targets)
    unbindTargets(gl)
    throw e
  }
  unbindTargets(gl)
  return targets
}

//Depth extent

var LO = [0, 0, 0]
var HI = [0, 0, 0]

//Writes the range of the distance along the view direction of the bounding boxes of the objects, clipped
//to the bounds of the scene, into out as [min, 1 / (max - min)]
function depthExtent(out, objects, camera, bounds) {
  var m = camera.model
  var v = camera.view
  var min = Infinity
  var max = -Infinity
  for(var i=0; i<objects.length; ++i) {
    var b = objects[i].bounds
    if(!b) {
      continue
    }
    //An object that projects onto the axes draws up to the bounds of the scene
    var project = objects[i].projectHasAlpha
    for(var j=0; j<3; ++j) {
      LO[j] = project ? bounds[0][j] : Math.max(b[0][j], bounds[0][j])
      HI[j] = project ? bounds[1][j] : Math.min(b[1][j], bounds[1][j])
    }
    if(LO[0] > HI[0] || LO[1] > HI[1] || LO[2] > HI[2]) {
      continue
    }
    for(var c=0; c<8; ++c) {
      var x = (c & 1) ? HI[0] : LO[0]
      var y = (c & 2) ? HI[1] : LO[1]
      var z = (c & 4) ? HI[2] : LO[2]
      var wx = m[0] * x + m[4] * y + m[8]  * z + m[12]
      var wy = m[1] * x + m[5] * y + m[9]  * z + m[13]
      var wz = m[2] * x + m[6] * y + m[10] * z + m[14]
      var ww = m[3] * x + m[7] * y + m[11] * z + m[15]
      var d = -(v[2] * wx + v[6] * wy + v[10] * wz + v[14] * ww)
      min = Math.min(min, d)
      max = Math.max(max, d)
    }
  }
  if(!(min <= max)) {
    min = 0
    max = 1
  }
  out[0] = min
  out[1] = 1 / Math.max(max - min, 1e-6)
}

//The passes of one scene

function createOIT(gl) {
  var mode       = 'off'
  var disabled   = []
  var maxBytes   = Infinity
  var caps       = null      //the result of the probe
  var config     = null      //what the passes use, or null if the context cannot run them
  var targets    = null
  var composite  = null
  var failReason = null      //why there are no targets of the size failWidth x failHeight
  var failWidth  = 0
  var failHeight = 0
  var next       = {}

  //What an object gets in drawOIT(camera, context)
  var context = {
    pass:             0,
    nodes:            NODES,
    anchored:         false,
    mrt:              false,
    group:            0,
    depthMap:         [0, 1],
    invSize:          [1, 1],
    anchorUnit:       0,
    opticalDepthUnit: 1
  }

  var oit = {
    status:   null,
    onstatus: null
  }

  function extension(name) {
    return disabled.indexOf(name) >= 0 ? null : gl.getExtension(name)
  }

  function release() {
    if(targets) {
      if(!gl.isContextLost()) {
        freeTargets(gl, targets)
      }
      targets = null
    }
  }

  //Sets the status, and calls onstatus if a field changed
  function report(active, reason, mixed) {
    next.active   = active
    next.reason   = reason
    next.anchored = active && config.anchored
    next.mrt      = active && config.mrt
    next.nodes    = active ? NODES : 0
    next.passes   = active ? (config.anchored ? 1 : 0) + (config.mrt ? 1 : TEXTURES) + 1 : 0
    next.format   = active ? config.format : null
    next.mixed    = mixed
    next.bytes    = active ? targetBytes(config, targets.width, targets.height, targets.shared) : 0
    var changed = !oit.status
    var i
    for(i=0; i<STATUS_KEYS.length && !changed; ++i) {
      changed = next[STATUS_KEYS[i]] !== oit.status[STATUS_KEYS[i]]
    }
    if(changed) {
      var status = {}
      for(i=0; i<STATUS_KEYS.length; ++i) {
        status[STATUS_KEYS[i]] = next[STATUS_KEYS[i]]
      }
      oit.status = status
      if(oit.onstatus) {
        oit.onstatus(status)
      }
    }
    return active
  }

  function inactive(reason, mixed) {
    release()
    return report(false, mode === 'auto' ? reason : 'off', mixed)
  }

  //The probe and the allocation leave state behind: put back the state of the opaque pass
  function restoreState(width, height) {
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

  function choose() {
    caps = probe(gl, extension)
    if(caps.reason) {
      return
    }
    //The anchor in 16 bit floats if they take MIN blending, to save memory
    var anchorFormat = caps.anchor.float16 ? 'float16' : caps.format
    config = {
      format:       caps.format,
      depthFormat:  caps.depthFormat,
      anchorFormat: anchorFormat,
      anchored:     caps.anchor[anchorFormat],
      mrt:          caps.mrt
    }
  }

  //Returns the reason if the targets of this size cannot be made
  function allocate(width, height, shared) {
    if(targetBytes(config, width, height, !!shared) > maxBytes) {
      return 'over-budget'
    }
    try {
      targets = allocTargets(gl, caps, config, width, height, shared)
    } catch(e) {
      //Once more with one target for each optical depth pass
      if(config.mrt) {
        config.mrt = false
        try {
          targets = allocTargets(gl, caps, config, width, height, shared)
        } catch(e2) {
        }
      }
    }
    return targets ? null : 'alloc-failed'
  }

  //mode is 'auto' or 'off'. options.disableExtensions lists WebGL extensions that the passes must not use.
  //options.maxBytes is the most that the render targets may take.
  oit.configure = function(nextMode, options) {
    options = options || {}
    release()
    mode       = nextMode === 'auto' ? 'auto' : 'off'
    disabled   = options.disableExtensions || []
    maxBytes   = options.maxBytes >= 0 ? options.maxBytes : Infinity
    caps       = null
    config     = null
    failReason = null
  }

  //Call in a frame in which no object draws through the passes
  oit.idle = function(reason, mixed) {
    return inactive(reason, !!mixed)
  }

  //Gets the render targets of this size ready. Returns true if the passes can draw.
  //mixed tells that other transparent objects draw in the same frame. color is a gl-texture2d of this size
  //that the scene has anyway, or null: a float texture serves as the accumulation target, which saves one.
  //The passes clear it.
  oit.prepare = function(width, height, mixed, color) {
    if(mode !== 'auto') {
      return inactive('off', mixed)
    }
    if(!caps) {
      choose()
      restoreState(width, height)
    }
    if(!config) {
      return inactive(caps.reason, mixed)
    }
    var shared = color && color.type === gl.FLOAT && config.format === 'float32' ? color.handle : null
    if(targets && (targets.width !== width || targets.height !== height || targets.shared !== !!shared)) {
      release()
    }
    if(targets && shared && targets.accumulation !== shared) {
      //The scene made its texture anew
      targets.accumulation = shared
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.accumulationFbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shared, 0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    }
    if(!targets) {
      if(!failReason || failWidth !== width || failHeight !== height) {
        failReason = allocate(width, height, shared)
        failWidth  = width
        failHeight = height
        restoreState(width, height)
      }
      if(failReason) {
        return inactive(failReason, mixed)
      }
    }
    return report(true, null, mixed)
  }

  function drawObjects(objects, camera) {
    for(var i=0; i<objects.length; ++i) {
      objects[i].drawOIT(camera, context)
    }
  }

  //The depth of the opaque objects, into the depth buffer that all targets share
  function depthPass(drawOpaque) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.accumulationFbo)
    gl.enable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.colorMask(false, false, false, false)
    gl.depthMask(true)
    gl.depthFunc(gl.LESS)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    drawOpaque()
  }

  //The nearest transparent depth of each pixel
  function anchorPass(objects, camera) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.anchorFbo)
    gl.clearColor(1000, 1000, 1000, 1000)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.blendEquation(caps.minmax.MIN_EXT)
    gl.blendFunc(gl.ONE, gl.ONE)
    context.pass = 0
    drawObjects(objects, camera)
    gl.blendEquation(gl.FUNC_ADD)
  }

  //The optical depth of each fragment, split between the two nodes next to its depth
  function opticalDepthPass(objects, camera) {
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.clearColor(0, 0, 0, 0)
    if(config.anchored) {
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, targets.anchor)
    }
    context.pass = 1
    if(config.mrt) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.opticalDepthFbo[0])
      caps.drawBuffers.drawBuffersWEBGL(targets.attachments)
      gl.clear(gl.COLOR_BUFFER_BIT)
      drawObjects(objects, camera)
    } else {
      for(var i=0; i<TEXTURES; ++i) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, targets.opticalDepthFbo[i])
        gl.clear(gl.COLOR_BUFFER_BIT)
        context.group = i
        drawObjects(objects, camera)
      }
      context.group = 0
    }
  }

  //The color of each fragment, weighted by the transmittance in front of it
  function colorPass(objects, camera) {
    for(var i=0; i<TEXTURES; ++i) {
      gl.activeTexture(gl.TEXTURE1 + i)
      gl.bindTexture(gl.TEXTURE_2D, targets.opticalDepth[i])
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.accumulationFbo)
    gl.clear(gl.COLOR_BUFFER_BIT)
    context.pass = 2
    drawObjects(objects, camera)
  }

  //Over the frame: the weighted mean color with the coverage of all fragments
  function compositePass() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.disable(gl.DEPTH_TEST)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    if(!composite) {
      composite = createShader(gl, vertSrc, compositeSrc, null, ATTRIBUTES)
    }
    composite.bind()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, targets.accumulation)
    composite.uniforms.accumulation  = 0
    composite.uniforms.opticalDepth0 = 1
    composite.uniforms.opticalDepth1 = 2
    composite.uniforms.opticalDepth2 = 3
    composite.uniforms.opticalDepth3 = 4
    composite.uniforms.invSize       = context.invSize
    drawTriangle(gl)

    for(var i=TEXTURES; i>=0; --i) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, null)
    }
    gl.disable(gl.BLEND)
  }

  //Draws the objects, which all have drawOIT, over the frame. Call after prepare returned true.
  //drawOpaque() draws what hides them. camera is {model, view, projection}.
  oit.render = function(objects, drawOpaque, camera, bounds, width, height) {
    context.anchored = config.anchored
    context.mrt = config.mrt
    context.invSize[0] = 1 / width
    context.invSize[1] = 1 / height
    depthExtent(context.depthMap, objects, camera, bounds)

    gl.viewport(0, 0, width, height)
    depthPass(drawOpaque)

    gl.colorMask(true, true, true, true)
    gl.depthMask(false)
    gl.enable(gl.BLEND)
    if(config.anchored) {
      anchorPass(objects, camera)
    }
    opticalDepthPass(objects, camera)
    colorPass(objects, camera)
    compositePass()
  }

  oit.dispose = function() {
    release()
    if(composite) {
      composite.dispose()
      composite = null
    }
  }

  inactive('off', false)

  return oit
}

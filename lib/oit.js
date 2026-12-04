'use strict'

// Order independent transparency for gl-plot3d: probe, render targets, composite shader and depth extent.
// The render loop (scene.js) drives the passes; objects draw themselves through obj.drawOIT.

var createGLShader = require('gl-shader')
var drawTriangle   = require('a-big-triangle')

// ---- Order independent transparency: per-pixel transmittance binning ----
// D: anchor pass (nearest transparent depth) + optical-depth pass + colour pass + composite.
// D2: the same without the anchor (global nodes over the depth extent of the transparent data).
// Everything is additive (or MIN for the anchor), so draw order does not matter.
var OIT_VARIANTS = {
  'D8':    {K: 8,  anchored: true},
  'D16':   {K: 16, anchored: true},
  'D2-8':  {K: 8,  anchored: false},
  'D2-16': {K: 16, anchored: false}
}

// TEST HOOKS ONLY. window.__plotlyOITTestHooks = {disableExt: ['WEBGL_draw_buffers', ...] (pretend these extensions
// are missing), failAlloc: true (make the render target allocation fail), anchorF32: true (32 bit anchor instead of
// 16 bit), noReuse: true (own colour and depth targets instead of sharing the accumBuffer's), timerLog: [] (record
// per-pass EXT_disjoint_timer_query timers; costs nothing when unset)}. The object is read when a scene is created
// and again on scene.setOIT() / scene.resetOIT(), never per frame. variant: 'D8' | 'D2-8' | 'D2-16' selects another
// node count or the variant without the anchor pass (default 'D16'). Nothing here is a supported API.
var OIT_HOOKS = {}

function oitLoadHooks() {
  OIT_HOOKS = (typeof window !== 'undefined' && window.__plotlyOITTestHooks) || {}
}

function oitDisabledExt() {
  return OIT_HOOKS.disableExt || []
}

// getExtension that honours the test hook disableExt
function oitExt(gl, name) {
  if(oitDisabledExt().indexOf(name) >= 0) return null
  return gl.getExtension(name)
}

var OIT_VERT = 'precision mediump float;\nattribute vec2 position;\nvoid main() {\n  gl_Position = vec4(position, 0, 1);\n}'

function oitMakeTex(gl, w, h, type) {
  var t = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, type, null)
  return t
}

function oitProbeShader(gl, body, withMRT) {
  var frag = (withMRT ? '#extension GL_EXT_draw_buffers : require\n' : '') +
    'precision highp float;\nuniform float v;\nvoid main() {\n' + body + '\n}'
  return createGLShader(gl, OIT_VERT, frag, null, [{name: 'position', type: 'vec2'}])
}

// reads the 2x2 float texture `tex` through a decoding pass into an RGBA8 target
function oitReadTex(gl, decode, rgba8Fbo, tex, scale) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, rgba8Fbo)
  gl.viewport(0, 0, 2, 2)
  gl.disable(gl.BLEND)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  decode.bind()
  decode.uniforms.tex = 0
  decode.uniforms.scale = scale
  drawTriangle(gl)
  var px = new Uint8Array(4)
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
  return px
}

function oitClose(px, want, tol) {
  for(var i = 0; i < 4; ++i) {
    if(Math.abs(px[i] - want[i]) > tol) return false
  }
  return true
}

// Functional 2x2 render-and-blend test of one float format. Returns what actually works.
function oitTestFormat(gl, type, mm, db) {
  var out = {complete: false, add: false, clear: false, minmax: false, mrt: false}
  var tmp = []
  var fbo = gl.createFramebuffer()
  var fbo2 = gl.createFramebuffer()
  var dfbo = gl.createFramebuffer()
  var texA = oitMakeTex(gl, 2, 2, type)
  var texB = oitMakeTex(gl, 2, 2, type)
  var texD = oitMakeTex(gl, 2, 2, gl.UNSIGNED_BYTE)
  var decode = null, draw = null, drawMRT = null
  try {
    while(gl.getError() !== gl.NO_ERROR) { /* flush */ }
    gl.bindFramebuffer(gl.FRAMEBUFFER, dfbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texD, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0)
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return out
    out.complete = true

    decode = createGLShader(gl, OIT_VERT,
      'precision highp float;\nuniform sampler2D tex;\nuniform vec4 scale;\nvoid main() {\n  gl_FragColor = texture2D(tex, vec2(0.5)) * scale;\n}',
      null, [{name: 'position', type: 'vec2'}])
    draw = oitProbeShader(gl, 'gl_FragColor = vec4(v, 2.0 * v, v / 3.0, 1.0);')

    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.colorMask(true, true, true, true)
    gl.depthMask(false)

    // 1. additive blending keeps values above 1 and sums three draws
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.viewport(0, 0, 2, 2)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendEquation(gl.FUNC_ADD)
    gl.blendFunc(gl.ONE, gl.ONE)
    draw.bind()
    draw.uniforms.v = 0.75
    for(var i = 0; i < 3; ++i) drawTriangle(gl)
    var px = oitReadTex(gl, decode, dfbo, texA, [0.25, 0.125, 0.5, 0.25])
    out.add = oitClose(px, [143, 143, 96, 191], 4) && gl.getError() === gl.NO_ERROR

    // 2. clear values above 1 are kept (the anchor is cleared to a large depth)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.viewport(0, 0, 2, 2)
    gl.clearColor(5, 5, 5, 5)
    gl.clear(gl.COLOR_BUFFER_BIT)
    px = oitReadTex(gl, decode, dfbo, texA, [0.125, 0.125, 0.125, 0.125])
    out.clear = oitClose(px, [159, 159, 159, 159], 4)

    // 3. MIN blending (the anchor) on this format
    if(mm) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.viewport(0, 0, 2, 2)
      gl.enable(gl.BLEND)
      gl.blendEquation(mm.MIN_EXT)
      gl.blendFunc(gl.ONE, gl.ONE)
      draw.bind()
      draw.uniforms.v = 0.7
      drawTriangle(gl)
      draw.uniforms.v = 0.3
      drawTriangle(gl)
      draw.uniforms.v = 0.9
      drawTriangle(gl)
      gl.blendEquation(gl.FUNC_ADD)
      px = oitReadTex(gl, decode, dfbo, texA, [1, 0.5, 1, 1])
      out.minmax = oitClose(px, [77, 77, 26, 255], 4) && gl.getError() === gl.NO_ERROR
    }

    // 4. two colour attachments written by one draw (WEBGL_draw_buffers)
    if(db && gl.getParameter(db.MAX_DRAW_BUFFERS_WEBGL) >= 2) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo2)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texA, 0)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, db.COLOR_ATTACHMENT1_WEBGL, gl.TEXTURE_2D, texB, 0)
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        drawMRT = oitProbeShader(gl, 'gl_FragData[0] = vec4(0.5);\n  gl_FragData[1] = vec4(0.25);', true)
        db.drawBuffersWEBGL([db.COLOR_ATTACHMENT0_WEBGL, db.COLOR_ATTACHMENT1_WEBGL])
        gl.viewport(0, 0, 2, 2)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE)
        drawMRT.bind()
        drawTriangle(gl)
        drawTriangle(gl)
        var pa = oitReadTex(gl, decode, dfbo, texA, [0.5, 0.5, 0.5, 0.5])
        var pb = oitReadTex(gl, decode, dfbo, texB, [0.5, 0.5, 0.5, 0.5])
        out.mrt = oitClose(pa, [128, 128, 128, 128], 4) && oitClose(pb, [64, 64, 64, 64], 4) &&
          gl.getError() === gl.NO_ERROR
      }
    }
  } catch(e) {
    out.error = String(e && e.message || e)
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.disable(gl.BLEND)
    gl.blendEquation(gl.FUNC_ADD)
    gl.deleteFramebuffer(fbo)
    gl.deleteFramebuffer(fbo2)
    gl.deleteFramebuffer(dfbo)
    gl.deleteTexture(texA)
    gl.deleteTexture(texB)
    gl.deleteTexture(texD)
    if(decode) decode.dispose()
    if(draw) draw.dispose()
    if(drawMRT) drawMRT.dispose()
    while(gl.getError() !== gl.NO_ERROR) { /* flush */ }
  }
  return out
}

var oitProbeCache = []

// Capability probe: functional, per context, cached. Never throws.
function oitProbe(gl) {
  var key = oitDisabledExt().join(',')
  for(var i = oitProbeCache.length - 1; i >= 0; --i) {
    var e = oitProbeCache[i]
    if(e.gl.isContextLost()) oitProbeCache.splice(i, 1)
    else if(e.gl === gl && e.key === key) return e.result
  }
  var res
  try {
    res = oitRunProbe(gl)
  } catch(err) {
    res = {ok: false, reason: 'probe-failed', error: String(err && err.message || err)}
  }
  oitProbeCache.push({gl: gl, key: key, result: res})
  return res
}

function oitRunProbe(gl) {
  var res = {ok: false, reason: null, accFmt: null, tauFmt: null, anchorOK: {}, mrtOK: false, maxDraw: 1, tests: {}}
  if(typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) {
    res.reason = 'webgl2-context'
    return res
  }
  var hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)
  if(!hp || !hp.precision) {
    res.reason = 'no-highp-fragment'
    return res
  }
  if(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < 6) {
    res.reason = 'few-texture-units'
    return res
  }
  var mm = oitExt(gl, 'EXT_blend_minmax')
  var db = oitExt(gl, 'WEBGL_draw_buffers')
  if(db) res.maxDraw = Math.min(gl.getParameter(db.MAX_DRAW_BUFFERS_WEBGL), gl.getParameter(db.MAX_COLOR_ATTACHMENTS_WEBGL))

  var hTex = oitExt(gl, 'OES_texture_half_float')
  var hCb = oitExt(gl, 'EXT_color_buffer_half_float')
  var fTex = oitExt(gl, 'OES_texture_float')
  var fCb = oitExt(gl, 'WEBGL_color_buffer_float')
  oitExt(gl, 'EXT_float_blend')
  var t16 = (hTex && hCb) ? oitTestFormat(gl, hTex.HALF_FLOAT_OES, mm, db) : null
  var t32 = (fTex && fCb) ? oitTestFormat(gl, gl.FLOAT, mm, db) : null
  res.tests = {f16: t16, f32: t32}
  var ok16 = !!(t16 && t16.complete && t16.add)
  var ok32 = !!(t32 && t32.complete && t32.add && t32.clear)
  if(ok16) res.hType = hTex.HALF_FLOAT_OES
  if(ok32) res.fType = gl.FLOAT
  if(!ok16 && !ok32) {
    res.reason = (!hTex || !hCb) && (!fTex || !fCb) ? 'no-float-target' :
      ((t32 && t32.complete && !t32.add) || (t16 && t16.complete && !t16.add)) ? 'no-float-blend' : 'probe-failed'
    return res
  }
  // accumulation (and anchor) in 32 bit floats when they blend, else 16 bit
  res.accFmt = ok32 ? 'f32' : 'f16'
  // optical depth is safe in 16 bit floats: use them whenever they work
  res.tauFmt = ok16 ? 'f16' : 'f32'
  res.anchorOK.f32 = !!(ok32 && mm && t32.minmax)
  res.anchorOK.f16 = !!(ok16 && mm && t16.minmax && t16.clear)
  res.mrtOK = !!(db && ((res.tauFmt === 'f16' ? t16 : t32).mrt))
  res.ok = true
  return res
}

// Optional per-pass GPU timers for measurements (test hook timerLog).
function oitTimerEnd(gl) {
  var log = OIT_HOOKS.timerLog
  if(!log || !log._open) return
  log._open.ext.endQueryEXT(log._open.ext.TIME_ELAPSED_EXT)
  log.push(log._open)
  log._open = null
}

function oitTimerBegin(gl, label) {
  var log = OIT_HOOKS.timerLog
  if(!log) return
  var ext = gl.getExtension('EXT_disjoint_timer_query')
  if(!ext) return
  oitTimerEnd(gl)
  var q = ext.createQueryEXT()
  ext.beginQueryEXT(ext.TIME_ELAPSED_EXT, q)
  log._open = {label: label, q: q, ext: ext}
}

function oitBytesPerPixel(fmt) {
  return fmt === 'f32' ? 16 : 8
}

function oitFreeTargets(gl, T) {
  if(!T) return
  var i
  if(T.anchorFbo) gl.deleteFramebuffer(T.anchorFbo)
  if(T.anchorTex) gl.deleteTexture(T.anchorTex)
  for(i = 0; i < T.tauFbo.length; ++i) gl.deleteFramebuffer(T.tauFbo[i])
  for(i = 0; i < T.tauTex.length; ++i) gl.deleteTexture(T.tauTex[i])
  gl.deleteFramebuffer(T.accFbo)
  if(!T.accShared) gl.deleteTexture(T.accTex)
  if(T.depthRB) gl.deleteRenderbuffer(T.depthRB)
}

// Allocates the render targets for one configuration; throws on failure.
function oitAllocTargets(gl, caps, cfg, w, h, accum) {
  var T = {accShared: false, w: w, h: h, reusedBytes: 0, anchorFbo: null, anchorTex: null, tauFbo: [], tauTex: [], accFbo: null, accTex: null, depthRB: null, bytes: 0}
  var nT = cfg.K / 4
  var db = cfg.db
  var typeOf = function(f) { return f === 'f32' ? caps.fType : caps.hType }
  try {
    if(OIT_HOOKS.failAlloc) throw new Error('forced allocation failure (test hook)')
    while(gl.getError() !== gl.NO_ERROR) { /* flush */ }
    // memory diet: share the depth buffer (and the float colour buffer) of the legacy accumulation FBO,
    // which exists at full size anyway. Its depth is 16 bit, as in today's pass (only used for occlusion).
    var sharedDepth = !!(cfg.reuse && accum && (accum.depth || accum._depth_rb))
    var sharedColour = !!(sharedDepth && accum._colorType === gl.FLOAT && cfg.accFmt === 'f32' && accum.color[0])
    if(sharedDepth) accum.shape = [w, h]
    var attachDepth
    if(sharedDepth) {
      attachDepth = function() {
        if(accum.depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, accum.depth.handle, 0)
        else gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, accum._depth_rb)
      }
      T.reusedBytes += w * h * 2 + (sharedColour ? w * h * 16 : 0)
    } else {
      T.depthRB = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, T.depthRB)
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, w, h)
      attachDepth = function() {
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, T.depthRB)
      }
      T.bytes += w * h * 4
    }
    var check = function(what) {
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('incomplete ' + what)
    }
    if(cfg.anchored) {
      T.anchorTex = oitMakeTex(gl, w, h, typeOf(cfg.anchorFmt))
      T.anchorFbo = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.anchorFbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T.anchorTex, 0)
      attachDepth()
      check('anchor')
      T.bytes += w * h * oitBytesPerPixel(cfg.anchorFmt)
    }
    for(var t = 0; t < nT; ++t) {
      T.tauTex.push(oitMakeTex(gl, w, h, typeOf(cfg.tauFmt)))
      T.bytes += w * h * oitBytesPerPixel(cfg.tauFmt)
    }
    if(cfg.mrt) {
      var f = gl.createFramebuffer()
      T.tauFbo.push(f)
      gl.bindFramebuffer(gl.FRAMEBUFFER, f)
      for(t = 0; t < nT; ++t) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, db.COLOR_ATTACHMENT0_WEBGL + t, gl.TEXTURE_2D, T.tauTex[t], 0)
      }
      attachDepth()
      check('tau (mrt)')
    } else {
      for(t = 0; t < nT; ++t) {
        var f2 = gl.createFramebuffer()
        T.tauFbo.push(f2)
        gl.bindFramebuffer(gl.FRAMEBUFFER, f2)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T.tauTex[t], 0)
        attachDepth()
        check('tau')
      }
    }
    if(sharedColour) {
      T.accTex = accum.color[0].handle
      T.accShared = true
    } else {
      T.accTex = oitMakeTex(gl, w, h, typeOf(cfg.accFmt))
      T.bytes += w * h * oitBytesPerPixel(cfg.accFmt)
    }
    T.accFbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.accFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T.accTex, 0)
    attachDepth()
    check('accumulation')
    if(sharedDepth) {
      // the accumulation FBO may reallocate its attachments: re-attach when the handles change
      var handles = function() { return [accum.depth ? accum.depth.handle : accum._depth_rb, accum.color[0].handle] }
      var seen = handles()
      T.resync = function() {
        accum.shape = [w, h]
        var now = handles()
        if(now[0] === seen[0] && now[1] === seen[1]) return
        seen = now
        var fbos = T.tauFbo.concat([T.accFbo])
        if(T.anchorFbo) fbos.push(T.anchorFbo)
        for(var i = 0; i < fbos.length; ++i) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbos[i])
          attachDepth()
        }
        if(sharedColour) {
          T.accTex = now[1]
          gl.bindFramebuffer(gl.FRAMEBUFFER, T.accFbo)
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, now[1], 0)
        }
      }
    }
    if(gl.getError() !== gl.NO_ERROR) throw new Error('gl error while allocating')
  } catch(e) {
    oitFreeTargets(gl, T)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindRenderbuffer(gl.RENDERBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    throw e
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.bindRenderbuffer(gl.RENDERBUFFER, null)
  gl.bindTexture(gl.TEXTURE_2D, null)
  return T
}

function oitCompositeSrc(K) {
  var s = 'precision highp float;\nuniform sampler2D oitAcc;\nuniform vec2 oitInvSize;\n'
  var i, nT = K / 4
  for(i = 0; i < nT; ++i) s += 'uniform sampler2D oitTau' + i + ';\n'
  s += 'void main() {\n  vec2 uv = gl_FragCoord.xy * oitInvSize;\n  float S = 0.0;\n'
  for(i = 0; i < nT; ++i) {
    s += '  vec4 t' + i + ' = texture2D(oitTau' + i + ', uv);\n  S += t' + i + '.x + t' + i + '.y + t' + i + '.z + t' + i + '.w;\n'
  }
  s += '  if(S <= 0.0) discard;\n  float A = 1.0 - exp(-S);\n  vec4 acc = texture2D(oitAcc, uv);\n'
  s += '  gl_FragColor = vec4(acc.rgb / max(acc.a, 1e-30) * A, A);\n}\n'
  return s
}

// Depth (distance along the view direction) range of the transparent data's bounding boxes.
function oitDepthExtent(objs, cp, sceneBounds) {
  var m = cp.model, v = cp.view
  var mn = Infinity, mx = -Infinity
  for(var i = 0; i < objs.length; ++i) {
    var b = objs[i].bounds
    if(!b) continue
    var lo = [0, 0, 0], hi = [0, 0, 0]
    var useScene = objs[i].projectHasAlpha
    for(var j = 0; j < 3; ++j) {
      lo[j] = useScene ? sceneBounds[0][j] : Math.max(b[0][j], sceneBounds[0][j])
      hi[j] = useScene ? sceneBounds[1][j] : Math.min(b[1][j], sceneBounds[1][j])
    }
    if(lo[0] > hi[0] || lo[1] > hi[1] || lo[2] > hi[2]) continue
    for(var c = 0; c < 8; ++c) {
      var x = (c & 1) ? hi[0] : lo[0]
      var y = (c & 2) ? hi[1] : lo[1]
      var z = (c & 4) ? hi[2] : lo[2]
      var wx = m[0] * x + m[4] * y + m[8] * z + m[12]
      var wy = m[1] * x + m[5] * y + m[9] * z + m[13]
      var wz = m[2] * x + m[6] * y + m[10] * z + m[14]
      var ww = m[3] * x + m[7] * y + m[11] * z + m[15]
      var d = -(v[2] * wx + v[6] * wy + v[10] * wz + v[14] * ww)
      if(d < mn) mn = d
      if(d > mx) mx = d
    }
  }
  if(!(mn <= mx)) { mn = 0; mx = 1 }
  var range = Math.max(mx - mn, 1e-6)
  return {min: mn, inv: 1 / range}
}

module.exports = {
  OIT_VARIANTS: OIT_VARIANTS,
  loadHooks: oitLoadHooks,
  hooks: function() { return OIT_HOOKS },
  ext: oitExt,
  probe: oitProbe,
  probeCache: oitProbeCache,
  freeTargets: oitFreeTargets,
  allocTargets: oitAllocTargets,
  compositeSrc: oitCompositeSrc,
  depthExtent: oitDepthExtent,
  timerBegin: oitTimerBegin,
  timerEnd: oitTimerEnd,
  VERT: OIT_VERT,
  createGLShader: createGLShader
}

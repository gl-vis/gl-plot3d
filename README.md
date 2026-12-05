gl-plot3d
=========
This is the core module for 3D plotting in gl-vis. It is compatible with the following modules:

* [gl-scatter3d](https://github.com/gl-vis/gl-scatter3d): 3D scatter plots
* [gl-line3d](https://github.com/gl-vis/gl-line3d): 3D line plots
* [gl-surface3d](https://github.com/gl-vis/gl-surface3d): 3D surface plots
* [gl-mesh3d](https://github.com/gl-vis/gl-mesh3d): General mesh drawing

This module (and this whole subecosystem) skew more towards the easy-side of the simple vs. easy tradeoff spectrum.  It has lots of options, but has opinionated and reasonable defaults which should make it suitable for small projects like mesh viewers or knocking out one-off data visualizations.  If you want more precise, low level control, check out [stack.gl](https://stack.gl).

# Examples

### Scatter plot

[<img src="images/scatter3d.png" width="400px" alt="3D scatter plot">](http://requirebin.com/?gist=cf75d78184f6b8cac15a) [![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=cf75d78184f6b8cac15a)

```javascript
var createScene   = require('gl-plot3d').createScene
var createCamera  = require('gl-plot3d').createCamera
var createScatter = require('gl-scatter3d')
var bunny         = require('bunny')

var scene = createScene()

var scatter = createScatter({
  gl:             scene.gl,
  position:       bunny.positions,
  size:           10,
  glyph:          '★',
  orthographic:   true,
  lineColor:      [0,0,0],
  color:          [1,0,0],
  lineWidth:      1,
  projectOpacity: 0.3
})

scene.add(scatter)
```

### Line plot

[<img src="images/line3d.png" width="400px" alt="3D line plot">](http://requirebin.com/?gist=16dee68aba0f2aee6068) [![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=16dee68aba0f2aee6068)

```javascript
var createScene = require('gl-plot3d').createScene
var createLine  = require('gl-line3d')

var scene = createScene()

var points = []
for(var t = 0; t< 1000; ++t) {
  var theta = Math.PI * t / 200.0
  points.push([Math.cos(theta), 0.002 * t, Math.sin(theta)])
}

var linePlot = createLine({
  gl:        scene.gl,
  position:  points,
  lineWidth: 5,
  color:     [1,0,0]
})

scene.add(linePlot)
```

### Surfaces

[<img src="images/surface3d.png" width="400px" alt="3D surface plot">](http://requirebin.com/?gist=1191b34203ffd9adc905)
[![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=1191b34203ffd9adc905)

```javascript
var createScene       = require('gl-plot3d').createScene
var createSurfacePlot = require('gl-surface3d')
var ndarray           = require('ndarray')
var fill              = require('ndarray-fill')
var diric             = require('dirichlet')

var scene = createScene()

var field = ndarray(new Float32Array(512*512), [512,512])
fill(field, function(x,y) {
  return 128 * diric(10, 10.0*(x-256)/512) * diric(10, 10.0*(y-256)/512)
})

var surface = createSurfacePlot({
  gl:             scene.gl,
  field:          field,
  contourProject: true
})

scene.add(surface)
```

### Parametric surfaces

[<img src="images/torus3d.png" width="400px" alt="3D parametric surface plot">](http://requirebin.com/?gist=5feeac1f3767298d55ca) [![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=5feeac1f3767298d55ca)

```javascript
var createScene   = require('gl-plot3d').createScene
var createSurface = require('gl-surface3d')
var ndarray       = require('ndarray')

var scene = createScene()

var size = 64
var coords = [
  ndarray(new Float32Array(4*(size+1)*(size+1)), [2*size+1,2*size+1]),
  ndarray(new Float32Array(4*(size+1)*(size+1)), [2*size+1,2*size+1]),
  ndarray(new Float32Array(4*(size+1)*(size+1)), [2*size+1,2*size+1])
]
for(var i=0; i<=2*size; ++i) {
  var theta = Math.PI * (i - size) / size
  for(var j=0; j<=2*size; ++j) {
    var phi = Math.PI * (j - size) / size
    coords[0].set(i, j, (50.0 + 20.0 * Math.cos(theta)) * Math.cos(phi))
    coords[1].set(i, j, (50.0 + 20.0 * Math.cos(theta)) * Math.sin(phi))
    coords[2].set(i, j, 20.0 * Math.sin(theta))
  }
}

var surface = createSurface({
  gl:             scene.gl,
  coords:         coords,
  contourProject: true,
  showContour:    true
})

scene.add(surface)
```

### Meshes

[<img src="images/mesh3d.png" width="400px" alt="3D mesh">](http://requirebin.com/?gist=0d4c38d1aa80edbe4a28) [![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=0d4c38d1aa80edbe4a28)

```javascript
var createScene = require('gl-plot3d').createScene
var createMesh  = require('gl-mesh3d')
var bunny       = require('bunny')

var scene = createScene()

var mesh = createMesh({
  gl:         scene.gl,
  cells:      bunny.cells,
  positions:  bunny.positions,
  colormap:   'jet'
})

scene.add(mesh)
```

### Wireframe meshes

[<img src="images/wire3d.png" width="400px" alt="3D wire frame">](http://requirebin.com/?gist=37a8df8ace4ecafa010f) [![view on requirebin](http://requirebin.com/badge.png)](http://requirebin.com/?gist=37a8df8ace4ecafa010f)

```javascript
var createScene = require('gl-plot3d').createScene
var createMesh  = require('gl-mesh3d')
var bunny       = require('bunny')
var sc          = require('simplicial-complex')

var scene = createScene()

var mesh = createMesh({
  gl:         scene.gl,
  cells:      sc.skeleton(bunny.cells, 1),
  positions:  bunny.positions,
  colormap:   'jet'
})

scene.add(mesh)
```

# Install

```
npm i gl-plot3d
```

# API

## Scene Constructor

#### `var scene = require('gl-plot3d').createScene(canvas[, options])`

Creates a new scene object.

* `canvas` is an HTML canvas element into which the scene is inserted. (If not specified, a new fullscreen canvas is created and appended to the document)
* `gl` is a WebGL context (If not specified, a new context is created)
* `glOptions` is a set of options passed to the new WebGL context, `gl` is not specified
* `camera` an object storing camera options.  See [orbiter](https://github.com/mikolalysenko/orbiter) for more details
* `axes` options passed to the axes object.  See [gl-axes](https://github.com/mikolalysenko/gl-axes) for more details
* `spikes` options passed to the axes spikes.  See [gl-spikes](https://github.com/mikolalysenko/gl-spikes) for more details
* `clearColor` a length 4 array of color values for the clear
* `fovy` the vertical field of view
* `zNear` near clip plane distance
* `zFar` far clip plane distance
* `pickRadius` the distance for mouse picking
* `autoBounds` a flag, if set automatically recalculates object bounds (default `true`)
* `autoScale` a flag, if set automatically scales the data set to unit length, preserving aspect ratio (default `true`)
* `autoCenter` a flag, if set translates data to the center of the coordinate system (default `true`)
* `clipToBounds` clip data points to remain within the axes bounds
* `snapToData` snap selections to data points
* `onselect` called whenever the currently highlighted data point changes
* `onrender` called whenever the scene is drawn
* `oit` `'auto'` blends transparent objects by depth with order independent transparency, see `scene.setOIT`. An object `{mode, disableExtensions, maxBytes}` also sets its options (default `'off'`)
* `onoitstatus` called with the status whenever the result of `scene.getOITStatus()` changes

## Methods

#### `scene.addObject(obj)`
Adds a new object to the scene

#### `scene.removeObject(obj)`
Removes an object from the scene

#### `scene.redraw()`
Forces an immediate redraw of the scene and pick buffer.  Useful if you are s

#### `scene.dispose()`
Destroys the scene and releases all associated resources.  Also destroys all attached objects.

#### `scene.setOIT(mode[, options])`
Selects how transparent objects blend.

* `mode` is `'off'` (default) or `'auto'`. With `'off'` they blend in the order of the draw calls. With `'auto'`, objects that have a `drawOIT` method blend by depth, and the order of the draw calls has no effect. Other transparent objects keep the draw order pass.
* `options.disableExtensions` is an array of names of WebGL extensions that the passes must not use, for a driver that reports an extension it cannot run, or to test a fallback
* `options.maxBytes` is the most memory the render targets may take. A frame that needs more blends in draw order.

`'auto'` needs a WebGL 1 context with float render targets that blend. Without them the scene blends in draw order. The render targets take 42 bytes for each pixel of the drawing buffer: 4 half float textures for the optical depth, 1 for the nearest depth and a 16 bit depth buffer. The color accumulates in the float texture that the scene has for the draw order pass. A scene without that float texture needs one more, up to 58 bytes for each pixel. That is the case on a mobile device and with `preserveDrawingBuffer: true` in `glOptions`. The scene frees the targets in a frame without such objects.

#### `scene.getOITStatus()`
Returns what the last frame did, as an object with these fields:

* `active` is `true` if objects were drawn with the order independent passes
* `reason` tells why not: `'off'`, `'no-transparent'`, `'no-oit-objects'`, `'webgl2-context'`, `'no-highp-fragment'`, `'few-texture-units'`, `'no-float-target'`, `'no-float-blend'`, `'probe-failed'`, `'over-budget'` or `'alloc-failed'`. It is `null` if `active` is `true`.
* `anchored` is `true` if the depth nodes of a pixel start at its nearest transparent fragment. This needs `EXT_blend_minmax`. Otherwise they span the depth range of all transparent objects.
* `mrt` is `true` if the optical depth is drawn in one pass, with `WEBGL_draw_buffers`, and not in 4
* `nodes` is the number of depth nodes of a pixel (16)
* `passes` is the number of times the objects are drawn (2 to 6)
* `format` is the type of the color target, `'float32'` or `'float16'`
* `mixed` is `true` if other transparent objects were drawn with the draw order pass in the same frame
* `bytes` is the size of the render targets, without a texture that the scene shares

### Objects with order independent transparency

An object takes part if it has a method `drawOIT(camera, context)`. The scene calls it once for each pass, in place of `drawTransparent(camera)`, with blending set to add what the fragment shader writes. `context` has these fields:

* `pass` is `0`, `1` or `2`
* `nodes` is the number of depth nodes, 16
* `anchored` and `mrt` as in the status. With `anchored`, pass 0 runs and passes 1 and 2 read its texture.
* `group` is the index of the render target of pass 1 if `mrt` is `false`, from 0 to 3
* `depthMap` is `[min, scale]`. For a fragment at the view space depth `z`, `f = (-z - min) * scale` is in 0 to 1 within the transparent objects.
* `invSize` is `[1 / width, 1 / height]` of the drawing buffer
* `anchorUnit` is the texture unit of the result of pass 0
* `opticalDepthUnit` is the first of the 4 texture units of the result of pass 1

In pass 0 the fragment shader writes `f` to all channels. In pass 1 it writes the optical depth of the fragment, `-log(1 - alpha)`, split between the two nodes next to its depth: 4 nodes for each render target, in `gl_FragData[0]` to `gl_FragData[3]` with `mrt`, else the 4 nodes of `group` in `gl_FragColor`. In pass 2 it writes `vec4(color * w, w)`, where `w` is the optical depth times the transmittance of the nodes in front of the fragment. [gl-scatter3d](https://github.com/gl-vis/gl-scatter3d) has an implementation in `lib/oit-fragment.glsl`.

## Properties

#### `scene.selection`
Information about the currently selected object in the scene.

#### `scene.objects`
A list of all objects in the scene.

#### `scene.canvas`
The canvas element associated with the scene

#### `scene.gl`
The WebGL context associated with the scene.

#### `scene.axes`
A reference to the axes object for the scene

#### `scene.camera`
A reference to the camera object for the scene

#### `scene.bounds`
Bounds for the scene


## Camera Constructor

#### `var camera = require('gl-plot3d').createCamera(element[, options])`

## Please refer to `3d-view-controls` for more info.
https://www.npmjs.com/package/3d-view-controls
https://github.com/mikolalysenko/3d-view-controls

# License
(c) 2015 Mikola Lysenko. MIT License

Development support by [plot.ly](http://plot.ly)

[<img src="images/plotly.png" width="250px">](http://plot.ly)

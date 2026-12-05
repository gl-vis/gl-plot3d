'use strict'

//Two rings of translucent points that pass through each other. With oit 'auto' the nearer ring
//covers the farther one at each crossing. With 'off' the ring that is added last covers the other.
//Needs a gl-scatter3d with drawOIT.

var createScene = require('../scene')
var createScatter = require('gl-scatter3d')

var scene = createScene({
  oit: 'auto',
  onoitstatus: function(status) {
    console.log('oit', status)
  }
})

function ring(color, tilt) {
  var position = []
  for(var i=0; i<2000; ++i) {
    var t = 2 * Math.PI * Math.random()
    var r = 1 + 0.15 * (Math.random() - 0.5)
    var x = r * Math.cos(t)
    var y = r * Math.sin(t)
    var z = 0.15 * (Math.random() - 0.5)
    position.push([x, y * Math.cos(tilt) - z * Math.sin(tilt), y * Math.sin(tilt) + z * Math.cos(tilt)])
  }
  return createScatter({
    gl:           scene.gl,
    position:     position,
    size:         12,
    orthographic: true,
    color:        color,
    opacity:      0.5,
    project:      false
  })
}

scene.add(ring([1,0,0], 0))
scene.add(ring([0,0,1], Math.PI / 2))

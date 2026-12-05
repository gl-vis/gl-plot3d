#extension GL_EXT_draw_buffers : require
precision highp float;

void main() {
  gl_FragData[0] = vec4(0.5);
  gl_FragData[1] = vec4(0.25);
}

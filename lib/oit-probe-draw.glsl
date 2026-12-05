precision highp float;

uniform float v;

void main() {
  gl_FragColor = vec4(v, 2.0 * v, v / 3.0, 1.0);
}

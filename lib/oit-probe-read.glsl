precision highp float;

uniform sampler2D tex;
uniform vec4 scale;

void main() {
  gl_FragColor = texture2D(tex, vec2(0.5)) * scale;
}

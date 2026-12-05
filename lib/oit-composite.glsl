precision highp float;

uniform sampler2D accumulation;
uniform sampler2D opticalDepth0, opticalDepth1, opticalDepth2, opticalDepth3;
uniform vec2 invSize;

void main() {
  vec2 uv = gl_FragCoord.xy * invSize;
  vec4 t0 = texture2D(opticalDepth0, uv);
  vec4 t1 = texture2D(opticalDepth1, uv);
  vec4 t2 = texture2D(opticalDepth2, uv);
  vec4 t3 = texture2D(opticalDepth3, uv);
  float total = 0.0;
  total += t0.x + t0.y + t0.z + t0.w;
  total += t1.x + t1.y + t1.z + t1.w;
  total += t2.x + t2.y + t2.z + t2.w;
  total += t3.x + t3.y + t3.z + t3.w;
  if(total <= 0.0) discard;
  float coverage = 1.0 - exp(-total);
  vec4 sum = texture2D(accumulation, uv);
  gl_FragColor = vec4(sum.rgb / max(sum.a, 1e-30) * coverage, coverage);
}

/**
 * A single specialised PBR program, standing in for three's MeshStandardMaterial.
 *
 * This is the heart of the size question. three ships one uber-shader covering
 * every material, light and feature permutation, assembled at runtime from
 * ~130 kB of chunk sources. This game needs exactly one combination: metal /
 * rough surfaces, an emissive term, one ambient + one spot + N point lights, and
 * linear fog. Written directly that is a couple of hundred lines.
 *
 * The maths mirrors three's: GGX specular with a Smith height-correlated
 * visibility term, Lambert diffuse, three's punctual distance falloff and its
 * spot cone smoothstep. Output is linear HDR - tone mapping and sRGB happen in
 * the composite pass after bloom, exactly as OutputPass does today.
 *
 * Lighting is done in view space so OGL's built-in `normalMatrix` can be used
 * directly; that matrix is the inverse transpose of the model-view matrix, so it
 * stays correct under the non-uniform scales several symbols use.
 */

export const MAX_POINT_LIGHTS = 5;

export const standardVertex = /* glsl */ `
  attribute vec3 position;
  attribute vec3 normal;

  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;
  uniform mat3 normalMatrix;

  varying vec3 vNormal;
  varying vec3 vViewPos;

  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

export const standardFragment = /* glsl */ `
  precision highp float;

  #define PI 3.141592653589793
  #define RECIPROCAL_PI 0.3183098861837907
  #define MAX_POINT_LIGHTS ${MAX_POINT_LIGHTS}

  uniform vec3 uColor;
  uniform vec3 uEmissive;
  uniform float uEmissiveIntensity;
  uniform float uMetalness;
  uniform float uRoughness;
  uniform float uOpacity;

  uniform vec3 uAmbient;
  uniform vec3 uPointColor[MAX_POINT_LIGHTS];
  uniform vec3 uPointPos[MAX_POINT_LIGHTS];
  uniform float uPointDistance[MAX_POINT_LIGHTS];
  uniform float uPointDecay[MAX_POINT_LIGHTS];

  uniform vec3 uSpotColor;
  uniform vec3 uSpotPos;
  uniform vec3 uSpotDir;
  uniform float uSpotDistance;
  uniform float uSpotDecay;
  uniform float uSpotCosOuter;
  uniform float uSpotCosInner;

  uniform float uDebug;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;

  varying vec3 vNormal;
  varying vec3 vViewPos;

  // three's getDistanceAttenuation, windowing term included.
  float distanceAttenuation(float dist, float cutoff, float decay) {
    float falloff = 1.0 / max(pow(dist, decay), 0.01);
    if (cutoff > 0.0) {
      float t = clamp(1.0 - pow(dist / cutoff, 4.0), 0.0, 1.0);
      falloff *= t * t;
    }
    return falloff;
  }

  vec3 fresnelSchlick(vec3 f0, float vDotH) {
    return f0 + (vec3(1.0) - f0) * pow(clamp(1.0 - vDotH, 0.0, 1.0), 5.0);
  }

  float distributionGGX(float nDotH, float a) {
    float a2 = a * a;
    float d = (nDotH * a2 - nDotH) * nDotH + 1.0;
    return a2 / (PI * d * d);
  }

  float visibilityGGX(float nDotL, float nDotV, float a) {
    float a2 = a * a;
    float gv = nDotL * sqrt(nDotV * nDotV * (1.0 - a2) + a2);
    float gl = nDotV * sqrt(nDotL * nDotL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-6);
  }

  void addLight(
    vec3 lightColor, vec3 lightDir, vec3 n, vec3 viewDir,
    vec3 diffuseColor, vec3 specularF0, float roughness,
    inout vec3 diffuse, inout vec3 specular
  ) {
    float nDotL = clamp(dot(n, lightDir), 0.0, 1.0);
    if (nDotL <= 0.0) return;
    vec3 halfDir = normalize(lightDir + viewDir);
    float nDotV = clamp(dot(n, viewDir), 0.0, 1.0);
    float nDotH = clamp(dot(n, halfDir), 0.0, 1.0);
    float vDotH = clamp(dot(viewDir, halfDir), 0.0, 1.0);

    vec3 irradiance = nDotL * lightColor;
    diffuse += irradiance * RECIPROCAL_PI * diffuseColor;

    float a = max(roughness * roughness, 0.0025);
    vec3 F = fresnelSchlick(specularF0, vDotH);
    specular += irradiance * F * distributionGGX(nDotH, a) * visibilityGGX(nDotL, nDotV, a);
  }

  void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) n = -n;
    vec3 viewDir = normalize(-vViewPos);

    float roughness = clamp(uRoughness, 0.0325, 1.0);
    vec3 diffuseColor = uColor * (1.0 - uMetalness);
    vec3 specularF0 = mix(vec3(0.04), uColor, uMetalness);

    vec3 diffuse = vec3(0.0);
    vec3 specular = vec3(0.0);

    for (int i = 0; i < MAX_POINT_LIGHTS; i++) {
      vec3 toLight = uPointPos[i] - vViewPos;
      float dist = length(toLight);
      vec3 lightColor = uPointColor[i] * distanceAttenuation(dist, uPointDistance[i], uPointDecay[i]);
      addLight(lightColor, toLight / max(dist, 1e-4), n, viewDir,
               diffuseColor, specularF0, roughness, diffuse, specular);
    }

    vec3 toSpot = uSpotPos - vViewPos;
    float spotDist = length(toSpot);
    vec3 spotDirN = toSpot / max(spotDist, 1e-4);
    float cone = smoothstep(uSpotCosOuter, uSpotCosInner, dot(spotDirN, -normalize(uSpotDir)));
    if (cone > 0.0) {
      vec3 lightColor = uSpotColor * cone * distanceAttenuation(spotDist, uSpotDistance, uSpotDecay);
      addLight(lightColor, spotDirN, n, viewDir,
               diffuseColor, specularF0, roughness, diffuse, specular);
    }

    if (uDebug > 0.5 && uDebug < 1.5) { gl_FragColor = vec4(n * 0.5 + 0.5, 1.0); return; }
    if (uDebug > 1.5 && uDebug < 2.5) { gl_FragColor = vec4(diffuse, 1.0); return; }
    if (uDebug > 3.5) { gl_FragColor = vec4(uPointColor[2] * 0.2, 1.0); return; }
    if (uDebug > 2.5) {
      vec3 toL = uPointPos[2] - vViewPos;
      float nl = clamp(dot(n, normalize(toL)), 0.0, 1.0);
      gl_FragColor = vec4(vec3(nl), 1.0); return;
    }

    vec3 color = diffuse + specular
               + uAmbient * RECIPROCAL_PI * diffuseColor
               + uEmissive * uEmissiveIntensity;

    color = mix(color, uFogColor, smoothstep(uFogNear, uFogFar, -vViewPos.z));

    gl_FragColor = vec4(color, uOpacity);
  }
`;

/**
 * The light block, shared by reference across every program, so one update per
 * frame reaches every material - the equivalent of three's lights UBO.
 */
export function createLightUniforms() {
  return {
    uAmbient: { value: [0.13, 0.14, 0.21] },
    // Plain Arrays, NOT Float32Arrays. OGL resolves array uniforms with
    // `Array.isArray(uniform.value)`, which a typed array fails, so a typed
    // array is silently never uploaded - it warns and moves on, and every light
    // reads as black in the shader.
    uPointColor: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => [0, 0, 0]) },
    uPointPos: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => [0, 0, 0]) },
    uPointDistance: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => 0) },
    uPointDecay: { value: Array.from({ length: MAX_POINT_LIGHTS }, () => 0) },
    uSpotColor: { value: [0, 0, 0] },
    uSpotPos: { value: [0, 0, 0] },
    uSpotDir: { value: [0, -1, 0] },
    uSpotDistance: { value: 40 },
    uSpotDecay: { value: 1.5 },
    uSpotCosOuter: { value: Math.cos(0.7) },
    uSpotCosInner: { value: Math.cos(0.7 * 0.4) },
    uDebug: { value: 0 },
    uFogColor: { value: [0.02, 0.02, 0.04] },
    uFogNear: { value: 18 },
    uFogFar: { value: 34 },
  };
}

/** Per-material defaults, matching the three materials they replace. */
export function materialUniforms({
  color = 0xffffff,
  emissive = 0x000000,
  emissiveIntensity = 0,
  metalness = 0.5,
  roughness = 0.5,
  opacity = 1,
} = {}) {
  return {
    uColor: { value: srgbToLinear(color) },
    uEmissive: { value: srgbToLinear(emissive) },
    uEmissiveIntensity: { value: emissiveIntensity },
    uMetalness: { value: metalness },
    uRoughness: { value: roughness },
    uOpacity: { value: opacity },
  };
}

/**
 * three treats material colours as sRGB and converts them to linear before
 * lighting; skipping this is the classic reason a hand-rolled renderer looks
 * washed out next to it.
 */
export function srgbToLinear(hex) {
  const to = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return [
    to(((hex >> 16) & 255) / 255),
    to(((hex >> 8) & 255) / 255),
    to((hex & 255) / 255),
  ];
}

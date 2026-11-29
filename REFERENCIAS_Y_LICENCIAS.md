# AeroCalma — Referencias y licencias

**Actualizado:** 29/11/2026. Complementa `REFERENCIAS_EXTERNAS_AEROCALMA.md` (análisis de repositorios de la serie F26–F39).

---

## 1. Software y servicios

| Recurso | Uso | Licencia / condición |
|---|---|---|
| Three.js r128 (+ PointerLockControls, EffectComposer, RenderPass, ShaderPass, UnrealBloomPass, shaders, GLTFLoader, SkeletonUtils, Sky) | Motor 3D, por CDN (cdnjs, jsDelivr) | MIT |
| Google Fonts (DM Sans, Playfair Display) | Tipografías | SIL Open Font License |
| Google Tag Manager `GTM-NLW39K7T` | Medición de visitas, **sólo con consentimiento** | Términos de Google; Consent Mode v2 |
| Netlify | Publicación del sitio estático | Términos del servicio |
| Web Speech API (`speechSynthesis`) | Lectura en voz cuando falta una grabación | Del navegador |

## 2. Contenido propio

| Recurso | Origen |
|---|---|
| Código, escenarios 3D y personas del aeropuerto | Originales, generados por código |
| Voces (`audios/voz`, `altoparlantes`, `tripulacion`, `comandante`), incluidas las 8 del Centro de Información (30–37, F96) | Grabaciones propias del consultorio (los originales `.m4a` no se publican) |
| Aerolínea **AERO CALMA AIRLINES**, matrícula **LV-PND**, emblema y aerolíneas de los tableros (Brisa, Horizonte, Nubes del Sur, Albatros, Pampa Air, Gaviota) | **Ficticias**, creadas para el juego (F99–F103). Los códigos de vuelo (ACL, BRS, HZT, NUB, ALB, PMP, GVT) son inventados para el juego |
| `privacidad.html` | Política de privacidad propia (F106) |
| `assets/dr-dagnino.jpg` | Foto propia del Dr. Pedro Nicolas Dagnino |
| Textos de zonas, Centro de Información, pausa y vuelo | Redacción original del proyecto; revisados por el Dr. el 28/11/2026 |
| **Sonido del hall** `audios/ambiente/hall-aeropuerto.mp3` | Ambiente **propio** (F117, 29/11/2026): murmullo armado con las grabaciones de voz del Dr. superpuestas, con cambios de tono y reverberación de sala grande, más un soplido de aire acondicionado. Se genera con `herramientas/generar-ambiente-hall.py`. Reemplaza al audio anterior, extraído de YouTube y sin licencia |

## 3. Contenido de terceros y enlaces

| Recurso | Cómo se usa | Condición |
|---|---|---|
| **Personajes con esqueleto** `assets/avatar/*.glb` (8 modelos) | Avatar elegible en "Personalizar mi experiencia", pasajeros del hall y la sala de embarque (F86–F87) personal sin rostro propio: agentes y handling (F88, modelos Suit y Worker recoloreados como uniforme) y, en F89, Madrid, la PSA (con gorra, charreteras, placa, arma enfundada y tonfa modeladas por código), la agente del B2 y el doctor; en F90, TCP (gorro, pañuelo, alas) y pilotos (gorra, anteojos de sol, charreteras, alas; pose sentada y saludo armados sobre los huesos) | **CC0 1.0** — Quaternius, *Ultimate Modular Men* (feb. 2022) y *Ultimate Modular Women* (abr. 2022). Convertidos a GLB con sólo 5 animaciones (Idle, Idle_Neutral, Walk, Run, Wave); se quitó la pistola del modelo "Suit" |
| Playlist "Animate a volar" — Aerolíneas Argentinas | Sólo enlace a YouTube, con atribución | Sin logos, sin descarga, sin embebido; se aclara que no hay convenio ni patrocinio |
| GeoFS (Cessna 172 en Buenos Aires) | Enlace externo | Servicio de terceros, se abre en otra pestaña |
| RENAPER (argentina.gob.ar) | Enlace externo | Sitio oficial |
| Sitios del consultorio (juegosconsultoriodagnino, Te Paso a Buscar) | Enlaces y vistas previas dibujadas | Propios |
| Cabina 737 de TurboSquid | **Sólo referencia visual**; la cabina se dibujó por código | No se descargó ni se usó el modelo (licenciado) |
| Fotos de amigos, colegas y personal | Fueron **sólo referencia de estilo** para los personajes por código (F62–F68); desde F89–F90 la PSA, la agente del B2, las TCP y los pilotos usan personajes genéricos con accesorios modelados por código | No se incluyen en el juego |
| SkyGuru (phobia.aero) y VALK | **Sólo referencia conceptual** de propósito | No se copió código, interfaz ni contenido |

## 4. Marcas

Aerolíneas Argentinas se menciona únicamente para atribuir la playlist enlazada. "PSA", "RENAPER" y "ANAC" se nombran con fines informativos. No se usan logotipos de terceros.

Desde F101 no quedan marcas de aerolíneas reales como decorado: el cartel de IBERIA del check-in pasó a ser de AERO CALMA AIRLINES, el vuelo del recorrido es el **ACL 3421** y los tableros usan aerolíneas ficticias.

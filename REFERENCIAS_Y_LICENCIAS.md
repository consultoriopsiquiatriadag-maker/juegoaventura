# AeroCalma — Referencias y licencias

**Actualizado:** 06/12/2026. Complementa `REFERENCIAS_EXTERNAS_AEROCALMA.md` (análisis de repositorios de la serie F26–F39).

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

### Fotos de aeronaves (Centro de Conocimiento, F122)

Fotos de Wikimedia Commons elegidas por el Dr. el 06/12/2026. Se redujeron a 960 px de ancho y se pasaron a WebP (cambio de formato y tamaño; sin otros cambios). Cada ficha muestra autor y licencia. Las fotos CC BY-SA se usan bajo la misma licencia; el resto del proyecto no queda alcanzado por ella. Los datos completos están en `assets/aeronaves/creditos.json`. Algunas fotos muestran colores de aerolíneas reales: se usan solo como fotos documentales con crédito, no como decorado del juego.

| Archivo | Autor | Licencia | Original |
|---|---|---|---|
| `assets/aeronaves/A320.webp` — Airbus A320 | Shougissime | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Airbus_A320_-_9A-BTL_from_Trade_Air_during_take_off_at_LFBT_airport.jpg) |
| `assets/aeronaves/B737.webp` — Boeing 737 | Acroterion | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:United_Boeing_737-800_N78509_BWI_MD1.jpg) |
| `assets/aeronaves/B777.webp` — Boeing 777 | MarcusObal | CC BY-SA 3.0 | [Commons](https://commons.wikimedia.org/wiki/File:Air_Canada_Boeing_777-333ER.jpg) |
| `assets/aeronaves/A380.webp` — Airbus A380 | Dmitry A. Mottl | Public domain | [Commons](https://commons.wikimedia.org/wiki/File:Airbus_A380.jpg) |
| `assets/aeronaves/B747.webp` — Boeing 747 | Acroterion | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Atlas_Air_Boeing_747-400_N481MC_BWI_MD21.jpg) |
| `assets/aeronaves/LJ35.webp` — Learjet 35 | Aeroprints.com | CC BY-SA 3.0 | [Commons](https://commons.wikimedia.org/wiki/File:LV-BOX_Learjet_35_(7316973830).jpg) |
| `assets/aeronaves/LJ60.webp` — Learjet 60 | Kambui | CC BY 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:Untitled_(Jet_Connections_Businessflight_AG)_Learjet_60_D-CLUB_(29337028492).jpg) |
| `assets/aeronaves/CJ3.webp` — Cessna Citation CJ3 | Sixflashphoto | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Cessna_525B_Citation_CJ3_N111KJ.jpg) |
| `assets/aeronaves/PH300.webp` — Embraer Phenom 300 | André Gerwing | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Embraer_EMB-505_Phenom_300_(c-n_50500370,_D-CAAF)_2025-05-23_Andre_Gerwing_Collection_ID_023787.jpg) |
| `assets/aeronaves/C172.webp` — Cessna 172 | ZLEA | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Cessna_172_(N7385A,_cn_29485)_(4-12-2024).jpg) |
| `assets/aeronaves/C182.webp` — Cessna 182 | James from Cheltenham, Gloucestershire | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:G-MPLD_Cessna_182_Oxford_Aviation_Academy_(Oxford)_Ltd_(26154706753).jpg) |
| `assets/aeronaves/PA28.webp` — Piper PA-28 | ZLEA | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Piper_PA-28-181_Archer_TX_(N697LH,_cn_2881686)_(3-11-2024).jpg) |
| `assets/aeronaves/DHC6.webp` — DHC-6 Twin Otter | Daniel Case | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:Twin_Otter_beginning_takeoff_from_airstrip_near_Margaret_Lake,_Ivvavik_National_Park.jpg) |
| `assets/aeronaves/AT42.webp` — ATR 42 | Mosbatho | CC BY 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:ATR_42_of_AirSWIFT_departing_from_Palawan.jpg) |
| `assets/aeronaves/AT72.webp` — ATR 72 | Andrew Thomas from Shrewsbury, UK | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:PK-WFO_ATR_ATR-72-500_(ATR-72-212A)_(cn_936)_Wings_Air._(8129977326)_(2).jpg) |
| `assets/aeronaves/C208.webp` — Cessna 208 Caravan | Gzen92 | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Cessna_208_apr%C3%A8s_l%27embarquement_(Colmar).jpg) |
| `assets/aeronaves/B206.webp` — Bell 206 | Jan Ainali | CC BY-SA 3.0 | [Commons](https://commons.wikimedia.org/wiki/File:Bell_206_JetRanger_-_Heliair.JPG) |
| `assets/aeronaves/B407.webp` — Bell 407 | Ralf Roletschek | CC BY-SA 3.0 de | [Commons](https://commons.wikimedia.org/wiki/File:11-09-fotofluege-cux-allg-04.jpg) |
| `assets/aeronaves/R44.webp` — Robinson R44 | Diego Delso | CC BY-SA 4.0 | [Commons](https://commons.wikimedia.org/wiki/File:Helic%C3%B3ptero_Robinson_R44,_Portage,_Alaska,_Estados_Unidos,_2017-08-22,_DD_42.jpg) |
| `assets/aeronaves/H125.webp` — Airbus H125 / AS350 | Jonathan Payne from Ayr, United Kingdom | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:N347AH_AS350_(32015552730).jpg) |
| `assets/aeronaves/E145.webp` — Embraer ERJ 145 | Markus Eigenheer from Genève | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:F-GRGJ,_Embraer_ERJ-145,_HOP!_(19847731552).jpg) |
| `assets/aeronaves/CRJ2.webp` — Bombardier CRJ200 | Adrian Pingstone | Dominio público (PD-user) | [Commons](https://commons.wikimedia.org/wiki/File:Cimber.air.crj-200.oy-rja.arp.jpg) |
| `assets/aeronaves/SF34.webp` — Saab 340 | bomberpilot | CC BY-SA 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:Saab_340_of_the_Swedish_Air_Force_(8736260962).jpg) |
| `assets/aeronaves/B190.webp` — Beechcraft 1900D | Jordan Vuong | CC BY 2.0 | [Commons](https://commons.wikimedia.org/wiki/File:Ad_Astral_Aviation_Beechcraft_1900_landing_at_Perth_Airport_(cropped).jpg) |

## 4. Marcas

Aerolíneas Argentinas se menciona únicamente para atribuir la playlist enlazada. "PSA", "RENAPER" y "ANAC" se nombran con fines informativos. No se usan logotipos de terceros como decorado; las fotos de aeronaves de la sección 3 pueden mostrar libreas reales, con crédito documental.

Desde F101 no quedan marcas de aerolíneas reales como decorado: el cartel de IBERIA del check-in pasó a ser de AERO CALMA AIRLINES, el vuelo del recorrido es el **ACL 3421** y los tableros usan aerolíneas ficticias.

# AeroCalma — Manifiesto F40–F49 (ejecutado como F74–F83)

**Proyecto:** personalización, inmersión aeronáutica y herramientas terapéuticas
**Sitio:** https://aerocalma.netlify.app/ · **Repositorio:** https://github.com/consultoriopsiquiatriadag-maker/juegoaventura (rama `main`)
**Carpeta de trabajo real:** `G:\Mi unidad\Dr.Dagnino\APLICACIONES Y SITIOS DEL CONSULTORIO\aeropuerto3d\juegoaventura`
**Cierre:** 26/11/2026

> La copia de `C:\Users\LABORATORIO\Desktop\OPEN CODE PRUEBA\...` quedó en F28 y **no debe usarse** sin antes hacer `git pull` (ver auditoría).
> Los números F40–F49 ya existían en el código, por eso las fases se ejecutaron como **F74–F83**, con el nombre del manifiesto entre paréntesis en cada commit.

---

## 1. Relación de fases y commits

| Manifiesto | Fase real | Qué se hizo | Commit |
|---|---|---|---|
| F40 Auditoría | **F74** | `AUDITORIA_AEROCALMA_F40.md`: arquitectura, cámaras, avatar, riesgos y manifiesto adaptado | `d017c85` |
| F43 Avatares | **F77** | Avatar del jugador con `buildCharacter` (femenino / masculino / neutro); espera, caminar, girar y detenerse con transición; sólo se anima si se ve | `37325f4` |
| F41 Cámaras | **F75** | Primera persona, tercera cercana ("sobre el hombro") y panorámica; Tab, botón 🎥 (también táctil) y Pausa; cambio suave o instantáneo; evita paredes; primera persona forzada en manga, cabina, vuelo y pasillo de llegadas | `02f5eb7` |
| F42 Personalización | **F76** | "Personalizar mi experiencia": nombre (24), personaje, colores, cámara inicial, vista previa 3D; perfil sólo local con "Borrar mis preferencias"; nombre en bienvenida, progreso, cartelito del avatar, cartel en Madrid y pantalla final | `5567ef7` |
| F44 Centro de información | **F78** | Centro de Información Aeronáutica y Calma (local ex AeroCafé): 8 tarjetas con ilustración animada y lectura en voz; rótulo "contenido educativo"; corrección de cifras sin fuente en `data.js` y pantalla final; la pausa de café pasa al kiosko de la sala de embarque | `ad032c8` |
| F45 Regulación | **F79** | Botón "🤲 Necesito una pausa" (y tecla P): detiene el recorrido, baja sonido y movimiento; presente, grounding, respiración, relajación muscular, sensaciones, reencuadre, Modo Calma, seguir o terminar por hoy. Respiración suave sin retención por defecto. **Arreglo:** el grounding 5-4-3-2-1 no abría desde la Fase 5 | `5431035` |
| F46 Cabina | **F80** | Antes de sentarse: asiento (14C, 14A, 4C, 24C), intensidad (baja / moderada / mayor familiarización), movimiento y motores apagables (también en vuelo); etiquetas "✓ Normal" / "👂 Para vos" por etapa; rodaje, tren, toque en pista | `488c67b` |
| F47 Biblioteca | **F81** | Pantalla "Animate a volar" (playlist oficial verificada de Aerolíneas Argentinas, 4 episodios) con enlace externo, sin logos ni embebido; los paneles quedan por encima del HUD | `3b34af4` |
| F48 Integración | **F82** | Autodiagnóstico ampliado (46 chequeos); prueba de las 27 interacciones y del recorrido completo; mediciones. **Arreglo:** el aviso "Tests: …" que veían todos ahora sólo aparece con `?debug` | `d302a77` |
| (pedido del Dr.) | **F83-A** | Aligerar la carga: luces ajustadas antes del primer dibujo, sin captura del reflejo en calidad baja, máximo 24 luces en computadora, medición del armado (`window.__initTimes`) | `8970ecd` |
| F49 Validación | **F83** | Este manifiesto, `INFORME_VALIDACION_AEROCALMA.md`, `REFERENCIAS_Y_LICENCIAS.md`, `README.md` | (este commit) |

Fases anteriores de la misma serie de trabajo: F60–F73 (conversaciones, PSA, cabina 737, simulador, carteles, frente vidriado, cintas, plataforma y handling, sonido real del hall, porcentaje de carga).

---

## 2. Reglas del manifiesto: cómo se cumplieron

| Regla | Cumplimiento |
|---|---|
| Conservar desarrollos previos | Sin reemplazos masivos; cada fase en bloques `// FASE NN` |
| No duplicar controladores de cámara | `camera` sigue siendo el jugador; la tercera persona usa sólo una cámara de dibujo (`viewCam`) |
| No reemplazar NPC sin evaluar | Se reutilizó `buildCharacter` para el jugador; los NPC no se tocaron |
| Sin servicios pagos ni dependencias nuevas | Ninguna dependencia agregada; sigue siendo sitio estático |
| Modo de baja estimulación | Respetado en cámaras, avatar, Centro de Información, pausa y vuelo |
| Material de terceros | Sin modelos ni imágenes de terceros; Aerolíneas Argentinas sólo como enlace con atribución |
| No copiar SkyGuru / VALK | Contenido e interfaces originales |
| Simulaciones no presentadas como reales | Rótulos "contenido educativo" y "simulación educativa"; sin cifras de seguridad ni pronósticos |
| Datos personales | Nombre y preferencias sólo en `localStorage`; nada se envía a servicios externos |
| Git por fase | Un commit por fase, push sólo con autorización |

---

## 3. Pendientes

**Para el Dr. Dagnino (decisión o revisión clínica):**
1. **Revisar los textos educativos y terapéuticos** antes de considerarlos definitivos: `AEROINFO` (8 tarjetas), `CARE_*` (pausa) y las etiquetas del vuelo, en `game.js`.
2. **Sonido del hall** (`audios/ambiente/hall-aeropuerto.mp3`): proviene de un archivo descargado ("Sonido Ultra Realista 3D Binaural"). Confirmar que el autor permite su uso o reemplazarlo por una grabación propia o CC0.
3. Probar en **celulares reales** (Android e iPhone): tiempo hasta el menú, fluidez, botón de pausa y cámaras.

**Técnicos (opcionales):**
4. Armar Madrid (llegadas) recién durante el vuelo y liberar texturas de lienzos fijos, para bajar memoria en celulares con poca RAM.
5. Bajar el brillo del exterior en la plataforma (cielo y avión se ven muy claros).
6. Evaluar un humanoide GLB con esqueleto (sólo modelos CC0) si se quiere un avatar más realista.
7. Probar el vuelo completo con audio en un celular real (en las pruebas se usaron saltos).
8. Política de privacidad completa revisada por un especialista (hoy hay un aviso y consentimiento básico).

---

## 4. Continuación F84–F107 (pedidos del Dr., 27–28/11/2026)

| Fase | Qué se hizo | Commit |
|---|---|---|
| F84 | Ventanal polarizado en la puerta A7 y cielo más azul (el exterior ya no se ve quemado) | `1b77a64` |
| F85 | Personajes con esqueleto (Quaternius, CC0) elegibles como avatar; carga diferida en tercera persona | `39c1605` |
| F86–F88 | Pasajeros del hall y de la sala de embarque, agentes y handling con esqueleto; animación sólo cerca o a la vista | `7d89545` · `1102a7b` · `bee991e` |
| F89–F90 | Madrid, PSA (gorra, charreteras, placa, arma y tonfa), agente del B2, doctor, TCP y pilotos con esqueleto; pose sentada y saludo | `562c891` · `4de45ba` |
| F91 | Personajes a 1,96 m (escala del aeropuerto); doctor sentado | `2aba6a0` |
| F92 | Aviso de privacidad sólo en el menú y compacto; «Iniciar recorrido» más grande | `bb97fb4` |
| F93–F94 | Las personas esquivan al jugador, a veces lo frenan («¡Tenga cuidado en su paso, por favor!») y no se las puede atravesar | `3e8b910` · `acd023d` |
| F95–F97 | Personajes con esqueleto también en celular; Centro de Información con la voz del Dr. (audios 30–37), que suena al elegir la tarjeta | `f67014c` · `150379c` · `6da5c0f` |
| F98 | Cartel luminoso elevado del Centro de Información Aeronáutica | `72cc8bc` |
| F99 | Librea propia del avión de la puerta A7: AERO CALMA AIRLINES, matrícula LV-PND, emblema en la deriva | `d9f6c2a` |
| F100 | Se quitaron las cintas de equipaje sueltas detrás de los mostradores | `0ffa9b9` |
| F101 | Sin marcas reales de aerolíneas: cartel AERO CALMA, vuelo ACL 3421, aerolíneas ficticias en los tableros | `9aadffb` |
| F102 | Se quitaron 6 valijas decorativas mal ubicadas (invisibles) | ver `git log` |
| F103 | La librea también en el avión de llegada en Madrid | ver `git log` |
| F104 | La persona que te espera en Madrid te saluda con la mano | ver `git log` |
| F105 | Madrid se dibuja sólo cuando estás ahí (≈ 600 llamadas de dibujo menos por cuadro en Buenos Aires) | ver `git log` |
| F106 | Página `privacidad.html` con la política completa y botones para desactivar la medición y borrar los datos locales | ver `git log` |
| F107 | Esta actualización de la documentación | ver `git log` |

### Estado de los pendientes de la sección 3 (28/11/2026)

1. **Textos educativos y terapéuticos:** siguen pendientes de revisión profesional final (ahora el Centro de Información suena con la voz del Dr.).
2. **Sonido del hall:** licencia **todavía no confirmada**. Si no se consigue el permiso del autor, reemplazarlo por una grabación propia o una con licencia CC0.
3. **Celulares reales:** probados por el Dr. el 27/11/2026, «excelente».
4. **Madrid:** resuelto en F105 de otra manera (se oculta hasta que llegás, en lugar de armarse durante el vuelo). La memoria no baja, pero sí el trabajo de dibujo.
5. **Brillo del exterior:** resuelto en F84.
6. **Humanoide con esqueleto:** resuelto en F85–F91 (modelos CC0).
7. Vuelo completo con audio en un celular real: pendiente.
8. **Política de privacidad:** publicada en F106; conviene que la revise un especialista en protección de datos.

## 5. Continuación F108–F116 (pedidos del Dr., 28–29/11/2026)

| Fase | Qué se hizo | Commit |
|---|---|---|
| F108 | Salida del control de seguridad despejada: sin postes, jardineras, mostrador de información ni expendedora | `ed812d9` |
| F109 | Revistas de bienestar donde estaba la expendedora; el dispenser de mate ya no queda delante | `3d59ee4` |
| F110 | Correcciones del Dr. desde el documento de revisión: tres pensamientos de la pausa (pánico, turbulencia, "si los demás notan"), "calles de rodaje" y la hidratación en el servicio a bordo | `265cf6c` |
| F111 | Novena tarjeta del Centro de Información: «Alimentación e hidratación durante el viaje» (texto del Dr., con secciones antes / durante / después); menú de tarjetas en 3 × 3 | `c11b38f` |
| F112 | Audio 38 con la voz del Dr. (4 partes unidas, 3 min 26 s) | `145b563` |
| F113 | Sin el cartel «Activar controles»: se entra directo, se camina con el teclado y el primer click toma el mouse | `57a7054` |
| F114 | Barra de ayudas (Respirar, Escuchar guía, Consejos) como acordeón plegable, cerrado al empezar | `4c0c036` |
| F115 | Cartel del aterrizaje: «Ya se ve la pista. Falta muy poco.» (antes prometía un toque suave) | ver `git log` |
| F116 | Esta actualización de la documentación | `0fd036c` |
| F117 | Sonido del hall propio (murmullo hecho con las grabaciones del Dr.); se quitó el audio extraído de YouTube | ver `git log` |

### Estado de los pendientes (29/11/2026)

1. **Textos educativos y terapéuticos:** revisados por el Dr. en el documento «AeroCalma — Revisión de textos educativos» (28/11/2026); cambios aplicados en F110, F111 y F115.
2. **Sonido del hall:** resuelto en F117 con un ambiente propio. El audio anterior (extraído de YouTube, sin licencia) ya no se publica, aunque sigue en el historial de git.
3. **Vuelo completo con audio en un celular real:** pendiente (incluye probar el acordeón de ayudas y la tarjeta 9).
4. **Mouse de entrada en la computadora (F113):** verificar en un navegador real; la vista previa de desarrollo no permite tomar el mouse.
5. **Accesibilidad con lector de pantalla y sólo teclado:** pendiente.
6. **Política de privacidad:** conviene que la revise un especialista en protección de datos.

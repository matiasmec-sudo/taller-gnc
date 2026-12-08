# Sistema de licencias

Cada vez que un taller usa "Leer datos con IA" en la app, se gasta crédito de
la API de Anthropic (facturado a la cuenta del dueño del proyecto). Para
controlar qué talleres pueden usar esa función, hay un sistema simple de
códigos de licencia:

- **Pantalla de activación** (`taller-gnc-web/index.html`): al abrir la app,
  si no existe la clave `gnc_license_code` en `localStorage`, se muestra una
  pantalla que pide un código antes de cargar el resto de la app. El código
  ingresado se guarda tal cual en `localStorage`.
- **Cerrar sesión** (menú ☰ y Mi taller → Licencia del equipo): sube lo pendiente
  a la nube, borra los datos de ese equipo y vuelve a la pantalla de activación.
  Si no puede confirmar la copia, frena y avisa. `gnc_datos_de_v1` guarda de qué
  código son los datos locales: al activar otro código, pregunta si es el mismo
  taller antes de mezclar.
- **Validación en el servidor** (`taller-gnc-web/api/read-docs.js`): el
  código guardado se manda en el campo `license` del body al llamar a
  `/api/read-docs`. El endpoint lo compara contra la variable de entorno
  `LICENSE_CODES` de Vercel (lista de códigos válidos separados por coma,
  ej. `GNC-0001,GNC-0002`). Si el código no está en la lista, responde
  `403` sin llegar a llamar a la API de Anthropic. Si es válido, se descarta
  el campo `license` antes de reenviar el resto del body a Anthropic (esa
  API no lo espera).
- El front (`runScan`) muestra un error claro si la respuesta es `403`,
  indicando que el código de licencia no es válido.

**Importante:** la variable `LICENSE_CODES` se configura directamente en
Vercel (Project Settings → Environment Variables), no vive en este
repositorio. Sin esa variable configurada, todos los pedidos son rechazados
con 403 por defecto (fail-closed).

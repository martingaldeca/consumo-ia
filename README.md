# Consumo IA · v2

Panel para GNOME Shell 46: cuotas de Codex y Claude, actividad de tokens y evolución del saldo de DeepSeek. Para Google AI Studio muestra peticiones, tokens, gasto y el saldo de prepago leído desde Chrome. Diseño oscuro tipo IDE, cifras monoespaciadas y acentos cian, terracota y violeta.

Este repositorio no contiene credenciales ni datos de cuentas. Cada instalación guarda su token de DeepSeek en el llavero local de Ubuntu y su historial en un archivo privado del usuario.

## Instalación

```sh
git clone https://github.com/martingaldeca/consumo-ia.git
cd consumo-ia
bash ./install.sh
```

Cierra sesión y vuelve a entrar después de actualizar. GNOME conserva el JavaScript cargado durante la sesión; volver a activar la extensión no sustituye esos módulos. El instalador no cierra tu sesión.

Si ya tienes `~/.local/bin/codexbar` como módulo de Waybar, el instalador lo conserva como `~/.local/bin/codexbar-waybar` e instala en su lugar el adaptador CLI que necesita esta extensión. Si encuentra el ejecutable `codex` en tu `PATH`, también crea el enlace `~/.local/bin/codex` para habilitar Actividad.

La instalación retira solamente la entrada `~/scripts/imprimir_barra_codex.sh` (o su ruta absoluta) de Executor y reinicia esa extensión si estaba habilitada para cancelar consultas antiguas. Conserva el script, las otras entradas y los archivos `.env`. La barra antigua no se restaura al desactivar Consumo IA.

## Resumen

Haz clic en el indicador. `C` muestra el porcentaje restante semanal de Codex, `Cl` el de Claude y `D` el saldo de DeepSeek. Un guion indica ausencia de datos; `!` indica un fallo de consulta.

La vista inicial muestra los proveedores activados en Ajustes. Spark y sus ventanas no aparecen. Si no hay cuota semanal general, se indica que no está disponible.

La barra representa el porcentaje restante. Su marca blanca es el restante ideal según el tiempo que falta para reiniciar. El color indica la diferencia respecto a ese ritmo: verde a partir de +5 puntos, ámbar en cero y rojo a partir de −5 puntos, con transiciones graduales. Una cuota agotada siempre es roja. Una diferencia positiva significa que has consumido menos que el ritmo uniforme de referencia. El porcentaje `C` de la barra superior usa ese mismo color.

Si tu cuenta de Codex tiene reinicios de límite sin usar, la tarjeta de Codex indica cuántos quedan y cuándo caduca cada uno, del más próximo al más lejano; los que vencen en menos de dos días se resaltan. Las fechas de caducidad usan tu hora local. La extensión solo los consulta: nunca canjea un reinicio. Claude no publica nada equivalente, así que su tarjeta no muestra reinicios.

Claude usa tu suscripción y la sesión de Claude Code en `~/.claude/.credentials.json` (o `CLAUDE_CONFIG_DIR`). No tienes que introducir otra clave. Muestra la cuota semanal y la ventana de 5 horas, con porcentajes restantes, ritmo y reinicios, además de límites de Sonnet, Opus o Fable cuando el proveedor los devuelve. Las cuotas semanales por modelo del campo `limits` aparecen también aunque no sean el límite activo, sin duplicar las cuotas del formato anterior. La barra prioriza la cuota semanal general y usa la sesión si no hay semanal. Si caduca la sesión, abre Claude Code para renovarla; la extensión vuelve a leer las credenciales en la siguiente consulta sin modificarlas ni copiarlas al historial. Puedes desactivar Claude o mostrarlo solo desde Ajustes.

Si usas varias cuentas de Claude Code con `CLAUDE_CONFIG_DIR` (por ejemplo, `alias claudeotra='CLAUDE_CONFIG_DIR="$HOME/.claude-otra" claude'`), cada directorio `~/.claude-<nombre>` con sesión iniciada aparece como una cuenta más. En Resumen, la tarjeta de Claude se divide en columnas, una por cuenta y con el email como título, alineadas por ventana de cuota. En la barra se muestran ambas cuotas semanales (`Cl 46 % / 98 %`). Si una cuenta falla, conserva su último dato y muestra el aviso en su columna. Las pestañas Tokens y Actividad usan las mismas columnas: una por cuenta, con sus tokens y su evolución de cuota. «En conjunto» y la fila «Suma de las cuentas» reúnen todas.

El token de DeepSeek existente se conserva en el llavero de Ubuntu. Para conectarlo o actualizarlo, abre **Ajustes → Conectar DeepSeek → Guardar y comprobar**. Se valida antes de guardarlo; una clave inválida no reemplaza la anterior.

Si el servicio del llavero se reinicia, la extensión renueva la conexión y reintenta la lectura. Si no hay una clave guardada o el llavero sigue sin responder, reutiliza la del cliente local: `DEEPSEEK_API_KEY` o `~/.config/deepseek/api_key` (respeta `DEEPSEEK_KEY_FILE` y `XDG_CONFIG_HOME`). No modifica ni copia esa credencial.

## Google AI Studio

En **Ajustes → Google AI Studio** introduce el ID que aparece tras `project=` en la URL de Gasto. Con el ID puedes abrir el panel del proyecto desde Resumen. Para consultar importes por BigQuery como alternativa al complemento de Chrome:

1. Usa una cuenta autenticada con `gcloud auth login` e instala el componente `bq` de Google Cloud CLI. Si tienes varias cuentas, introduce en Ajustes el correo que tiene acceso a facturación.
2. En **Cloud Billing → Exportación de la facturación → Exportación a BigQuery**, localiza la tabla de coste estándar o detallado. Copia su ID en formato `proyecto.dataset.gcp_billing_export_v1_…`. Puede estar en un proyecto distinto al de Gemini. La cuenta necesita **BigQuery Data Viewer** sobre la tabla y **BigQuery Job User** en el proyecto donde se ejecuta la consulta (el de la tabla).
3. Pulsa **Guardar**. La letra **G** muestra el gasto del mes antes de créditos. En **Resumen → Google AI Studio** se desglosan el coste, los créditos y el total neto de los últimos 28 días, en la moneda de facturación y con los días del Pacífico.

**Actividad y Tokens.** Activa la API de Cloud Monitoring en el proyecto de Gemini. La cuenta de `gcloud` necesita permiso para leer métricas y usar la API en ese proyecto. **Actividad** grafica las peticiones diarias a la API de Gemini. **Tokens** muestra entrada, salida y suma de las métricas de generación publicadas por Google. Se suman los niveles gratuitos y de pago, eligiendo el contador por proyecto para evitar duplicar las cuotas por usuario. Los días se agrupan en UTC. El día actual es parcial y **Total** cubre los datos que Google conserva dentro de los últimos 730 días. Las métricas se actualizan cada 15 minutos y con el botón de actualización, independientemente de BigQuery.

**Lecturas al visitar AI Studio (Chrome/Chromium).** El complemento local instalado por `install.sh` lee el crédito disponible al visitar Facturación y, si no se configura BigQuery, los importes del proyecto al visitar Gasto. La lectura de saldo requiere permiso para el componente de pagos incrustado de `payments.google.com` y verifica la cuenta de facturación.

1. En **Ajustes → Google AI Studio**, introduce el ID de la cuenta de facturación (el valor tras `billing=` en la dirección de Facturación, de la forma `XXXXXX-XXXXXX-XXXXXX`) y guarda.
2. En el perfil de Chrome donde tienes abierta la sesión de Google correspondiente, abre `chrome://extensions`, activa el modo de desarrollador y pulsa **Cargar descomprimida**. Selecciona `~/.local/share/consumo-ia/studio-browser` (o la ruta indicada por el instalador si usas `XDG_DATA_HOME`).
3. Visita **Facturación** o **Gasto** para guardar la lectura de esa página. Si ya la tienes abierta, pulsa el icono del complemento para leerla. Para actualizar una instalación existente, pulsa **Recargar** en `chrome://extensions`.

El panel conserva los últimos importes verificados y muestra su fecha. Puedes registrar el saldo manualmente en **Ajustes → Prepago de Google AI Studio**. **Actividad → Evolución de saldo** agrupa las lecturas por cuenta, proyecto y moneda.

La extensión consulta únicamente las filas del proyecto elegido y del servicio Gemini API. Lee la exportación cada hora y al pulsar actualizar. BigQuery puede cobrar por la consulta, que tiene un máximo de 1 GiB facturable por ejecución. Los cargos pueden tardar más de 24 horas en aparecer y los períodos anteriores al comienzo de la exportación pueden estar incompletos. El contador mensual de AI Studio puede adelantarse a la exportación. La selección de cuenta, proyecto y tabla se guarda en los ajustes de este equipo junto a la última lectura y su fecha. Si cambia la conexión, el panel descarta los importes de la anterior.

[Configurar la exportación de Cloud Billing](https://cloud.google.com/billing/docs/how-to/export-data-bigquery-setup) · [Facturación de la API de Gemini](https://ai.google.dev/gemini-api/docs/billing).

## Tokens

Selecciona **Hoy**, **7 días**, **30 días** o **Total** tanto en Tokens como en Actividad. **Total** abarca todo el historial disponible; para Codex usa el acumulado publicado por la cuenta, aunque el desglose diario sea parcial:

- **En conjunto:** tokens del período de cada proveedor, su suma, el acumulado de cada uno y las cifras en dólares de DeepSeek.
- **Tokens de Codex:** tokens del período, totales de hoy, 7 y 30 días, acumulado total, pico diario, racha y barras diarias publicadas por tu cuenta. Usa las flechas izquierda/derecha o el puntero para consultar cada valor. Los días se agrupan en UTC; un día ausente no se interpreta como cero.
- **Tokens de Claude:** tokens del período, totales de hoy, 7 y 30 días, acumulado registrado, pico diario y barras diarias de tus sesiones locales de Claude Code. También se incluyen en «En conjunto» y se muestran los de hoy en Resumen. Con varias cuentas, cada una ocupa una columna con esas mismas cifras; las barras comparten período y escala para poder compararlas, y debajo aparece la suma.
- **Tokens de DeepSeek:** lo mismo para las sesiones de Codex que usan DeepSeek: tokens del período, totales de hoy, 7 y 30 días, acumulado, pico diario y barras diarias.

Las estadísticas de Codex corresponden a lo que publica tu cuenta. No se deducen de la cuota, no representan costes de la API de OpenAI y no se filtran por modelo.

Los tokens de Claude se leen de `~/.claude/projects` (o `CLAUDE_CONFIG_DIR/projects`), incluidas las sesiones de subagentes. Se suman entrada, salida, creación y lectura de caché según los campos de uso de Claude; el desglose interno de duración de caché no se vuelve a sumar. Las entradas repetidas de una misma respuesta durante el streaming o en copias de sesiones se cuentan una sola vez y se actualizan cuando llega el uso final. Solo incluyen lo registrado en este equipo, no Claude web, móvil ni otros equipos, y no equivalen al porcentaje de cuota de la suscripción ni a una factura de API.

Los tokens de DeepSeek se leen de los registros de tus sesiones locales de Codex con DeepSeek, en `~/.codex-deepseek/sessions` (el `CODEX_HOME` que usa el comando `deepseek`). Son los tokens que la propia API ha reportado en esas sesiones: no incluyen otros clientes de DeepSeek ni se convierten a dólares. El gasto en dólares se estima con las muestras locales de saldo: se suman las bajadas y las recargas se contabilizan aparte. Por eso puede quedarse corto si faltan muestras o si el historial empezó después del inicio del período.

La ruta de sesiones respeta `DEEPSEEK_CODEX_HOME`. Tras un escaneo local completo, los días sin registros se muestran como **0 tokens**, también en los gráficos y en «En conjunto». Un fallo de lectura o una línea todavía incompleta no se interpreta como cero. Resumen incluye los tokens de DeepSeek de hoy, además del saldo.

## Actividad

- **Evolución de cuota:** porcentaje semanal usado de Codex y Claude, en gráficos separados a lo largo del período. Con varias cuentas de Claude hay un gráfico por cuenta, en columnas con la misma escala. El historial de cada cuenta adicional empieza cuando se instala esta versión: antes solo se registraba la principal.
- **Evolución de saldo:** saldo de DeepSeek en su moneda. Las variaciones pueden incluir consumo, recargas o promociones; no se etiquetan automáticamente como gasto.

Los dos gráficos se dibujan como una línea continua y suave: un tramo sin muestras se une con trazo discontinuo en lugar de dejar puntos sueltos, y una única muestra aislada se dibuja como una línea de nivel discontinua. La escala vertical se ajusta a lo observado y el máximo y el mínimo aparecen rotulados a la izquierda; el eje horizontal empieza en la primera muestra disponible del período.

## Actualizaciones y almacenamiento

La cuota de Codex y el saldo se consultan cada 30 segundos por defecto, con opciones de 1 minuto y 5 minutos. Claude se consulta cada 5 minutos para limitar las peticiones al proveedor. La actividad de tokens y los reinicios de límite de Codex se consultan al iniciar y cada 15 minutos. El botón actualiza todos los datos; abrir el panel consulta solo lo que ha quedado antiguo.

El historial de cuota y saldo se registra desde la activación de esta versión, cada cinco minutos mientras la extensión esté habilitada. Conserva todas las muestras disponibles, sin recortarlas a 30 días, en `~/.local/share/consumo-ia/history.json` (o el equivalente de `XDG_DATA_HOME`), con permisos privados y escrituras atómicas. Solo contiene fechas y métricas, sin claves, conversaciones ni solicitudes; las cuentas adicionales de Claude se identifican por el nombre de su carpeta, no por el email. El archivo crece con el uso. Las muestras que versiones anteriores ya descartaron no se pueden recuperar.

Las conversaciones no se copian: la extensión guarda en `consumo-ia/sessions.json`, junto a ese historial, el recuento diario de DeepSeek y hasta dónde ha leído cada fichero. Para Claude usa `consumo-ia/claude-sessions.json`, con métricas e identificadores de respuesta transformados en hashes para eliminar duplicados entre consultas y sesiones. Ambos archivos tienen permisos privados y se reconstruyen leyendo otra vez las sesiones si los borras.

Los huecos de más de 15 minutos se dibujan con trazo discontinuo. Una única muestra inicial es normal: hacen falta varias para ver la evolución. No hay un servicio adicional cuando la extensión está desactivada.

Las consultas son independientes y tienen un límite de 25 segundos. Un fallo conserva los últimos datos válidos e indica su antigüedad. Si una consulta se queda sin respuesta, al cumplirse el límite se descarta y la siguiente actualización la reintenta, en lugar de bloquear ese proveedor durante el resto de la sesión. El historial local sobrevive al cierre de sesión.

## Comprobaciones

```sh
for suite in model monitor migration activity history series sessions codexbar-cli claude claude-sessions deepseek google-studio; do
    gjs -m "tests/$suite.test.js"
done
glib-compile-schemas --strict --dry-run extension/schemas
```

No se ejecutan E2E ni builds de producción. Comprobación visual por el usuario: contraste y colores, ausencia de Spark y de la barra antigua, los proveedores activados en Resumen, las pestañas Resumen, Actividad y Tokens, filtros y teclado en los gráficos, color del porcentaje en la barra superior, escalado y cierre con Escape.

Dependencias: GNOME Shell 46, GJS, GTK4, libadwaita, Soup 3, Libsecret, el llavero de sesión y una sesión autenticada de Codex CLI. El instalador adapta un `codexbar` de Waybar existente y enlaza `~/.local/bin/codex` cuando el CLI está disponible. No requiere Node en ejecución ni cambios en tus clientes de DeepSeek.

Para desactivar: `gnome-extensions disable consumo-ia@local`.

Fuentes: [límites de Claude](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work), [consulta OAuth de Claude](https://github.com/steipete/CodexBar/blob/main/docs/claude.md#oauth-api-preferred), [recuento de tokens y caché de Claude](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#how-do-i-calculate-total-input-tokens-from-the-usage-fields), [actividad de Codex](https://learn.chatgpt.com/docs/app-server), [saldo de DeepSeek](https://api-docs.deepseek.com/api/get-user-balance/), [recarga de extensiones](https://gjs.guide/extensions/development/debugging.html#reloading-extensions).

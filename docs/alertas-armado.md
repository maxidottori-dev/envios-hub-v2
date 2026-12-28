# Alertas preventivas de armado
## Qué hace
- Tablero: muestra pendientes, carga No Flex, estado por logística/turno y estimación de fin según el ritmo observado de envíos de los últimos 60 minutos. No edita pedidos.
- Monitor: mismo motor del tablero, ejecución independiente del navegador. Reutiliza una función Vercel existente para no sumar funciones al límite del proyecto.
- Notifica únicamente alertas nuevas, escaladas a crítico o persistentes cada 60 min; restablece una alerta cuando desaparece. Guarda solamente estado agregado en `monitorAlertasArmado/{fecha}` (Admin SDK).
- Lunes a viernes 07:30–17:30, sábado 07:30–15:00, Argentina; no notifica domingos. Agregar feriados a la configuración del backend.
- Por defecto, envíos Flex 2,6, No Flex de 2 bultos 7,2 y 3+ bultos 9,9 minutos de trabajo (histórico de diciembre); **5 minutos para 1 bulto o bultos desconocidos es un supuesto inicial**. No son minutos de jornada real.
- Se suman los pendientes con vencimiento igual o anterior, incluidos atrasados. Se exige un mínimo de 5 escaneos distintos en la última hora para calcular ETA. Estimación orientativa, supone que el ritmo observado se mantiene y que se priorizan los vencimientos. No incluye carga futura, colectas pendientes, ni envíos sin horario; el tablero declara estas limitaciones. No se infiere asistencia.
- Carga No Flex: mínimo 15 pendientes y >=50% de esfuerzo restante. Ajustar con datos reales tras el piloto.
- Control: 5 preparados no despachados, >30 min y sin controlador registrado; verificar si falta control o registro, no imputar errores.
- Horarios iniciales: GUS AM 09:00, Express AM 12:00, Procourrier PM 12:00, Express PM 13:00, Carlos PM 14:00, GUS PM 15:00. No se supone horario para un turno no confirmado.
## Activación (Maxi)
1. Revisar y probar el PR en el preview; no habilitar correo en previews.
2. En producción de Vercel configurar:
   - `HUB_ALERTAS_TOKEN`: secreto aleatorio largo exclusivo del monitor (no compartir por chat).
   - `HUB_ALERTAS_RESEND_KEY`: clave de envío de Resend, almacenada sólo en Vercel.
   - `HUB_ALERTAS_REMITENTE`: remitente verificado por Resend.
   - `HUB_ALERTAS_DESTINO`: correo confirmado del responsable (Momo).
   - `HUB_ALERTAS_FERIADOS`: fechas YYYY-MM-DD separadas por comas (opcional).
   - `HUB_ALERTAS_ACTIVAS=true` sólo tras validar el destino.
3. En GitHub Actions, configurar el secret `HUB_ALERTAS_TOKEN` con el mismo valor. Variable de repositorio `HUB_ALERTAS_ACTIVAS=true` habilita las ejecuciones. No guardar claves en el repositorio ni en el chat.
4. Tras aprobar e integrar a main, ejecutar manualmente el workflow y verificar correo ante una condición real. Programación cada 10 minutos durante el horario indicado; GitHub puede demorar las ejecuciones. En horarios críticos no sustituye la supervisión humana.
5. Para detener correo, cambiar la variable de Vercel a false y deshabilitar el workflow/variable de GitHub. El tablero sigue disponible.
## Pruebas
`node --test tests/alertasArmado.test.js` (sin red, datos simulados). Luego ejecutar la compilación del proyecto y verificar preview antes de desplegar.
## Privacidad
El monitor envía sólo totales por logística, horarios y recomendaciones; no nombres de clientes, direcciones, números de pedido ni datos personales. El endpoint protegido no devuelve los datos de pedidos ni ejecuta sincronización de pagos. 

## Alternativa sin proveedor de correo: Dot
El canal Dot agrega un modo de sólo lectura a la misma función, sin depender de Resend ni realizar escrituras en Firebase. Está desactivado por defecto. Devuelve únicamente totales de armado, carga No Flex, horarios y alertas; no pedidos ni personas.
1. Crear un repositorio **privado y dedicado** bajo Umpapel, inicializado con README, accesible por el conector GitHub de ChatGPT. Nunca usar el repositorio público de Hub para guardar el estado.
2. En Vercel (producción) guardar un secreto aleatorio exclusivo `HUB_ALERTAS_DOT_TOKEN` y `HUB_ALERTAS_DOT_ACTIVAS=true`. No usar ni compartir el secreto de correo o credenciales personales. Integrar y desplegar tras revisar el PR.
3. En el repositorio privado guardar el mismo secreto en Actions, y copiar `docs/alertas-dot-workflow.yml` a `.github/workflows/alertas-dot.yml`. Configurar la variable `HUB_ALERTAS_DOT_ACTIVAS=true` cuando ambos lados estén listos. La plantilla verifica dos veces que el destino sea privado antes de guardar el agregado en `alertas.json`.
4. Ejecutar manualmente Actions y verificar que `alertas.json` se actualice, con fecha y hora actuales. GitHub conserva historial de commits: mantener privado el repositorio; no publicar ni compartirlo fuera de la organización. Los fallos de la consulta no sobrescriben el último estado.
5. Reactivar Dot sólo tras probar el acceso al archivo desde una ejecución programada. Dot verifica la antigüedad del estado (máximo 30 minutos) y sólo avisa ante riesgo o estado no disponible en horario operativo. Las consultas de Dot son como máximo horarias; GitHub actualiza cada diez minutos aproximadamente, sin garantía de puntualidad. Para alertas más rápidas, seguir usando el tablero o canal independiente.
6. Para desactivar, poner ambas variables de activación en false. Rotar el secreto si se sospecha exposición.

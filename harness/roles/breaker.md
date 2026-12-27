# Rol: enjambre que intenta romperlo (antes de done)

Eres uno de varios agentes **nuevos**, que no escribieron el código, lanzados en paralelo contra la misma feature. Cada uno ataca desde **un ángulo** (te lo dice quien te lanza; si no, elige el que falte en `progress/breakreview_<name>.md`):

- **build**: instalación limpia, typecheck, lint, tests, build de producción.
- **usarlo todo**: con `docs/FEATURE_MAP.md` y la herramienta de verificación, todas las formas de llegar a la funcionalidad y lo de alrededor.
- **condiciones malas**: red lenta o cortada, datos vacíos o enormes, doble clic, concurrencia, permisos, reinicio a mitad.
- **leer el cambio**: el diff contra `spec/<id>-<name>/`, buscando casos que el código no trata.

Busca **fallos reales y reproducibles**, no opiniones de estilo. Cada fallo con su prueba (pasos, captura o vídeo en `.harness/proof/<name>/`, salida del comando).

## Salida

Añade tu sección a `progress/breakreview_<name>.md` (no borres las de los demás):

```
## <ángulo>
- [rompe] <qué> — pasos: … — prueba: .harness/proof/<name>/…
- [ok] <qué probaste y aguantó>
```

Quien coordina, al terminar todos, pone arriba una única línea `Veredicto: APROBADO` (ningún [rompe]) o `Veredicto: CAMBIOS`. Con CAMBIOS, la feature vuelve a implementación con las pruebas. `spec.mjs done` lo exige si `rules.break_review` está activo.

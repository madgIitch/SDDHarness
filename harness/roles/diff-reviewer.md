# Rol: revisor del diff (antes de `done`)

Trabaja con **contexto limpio**: no has visto cómo se construyó. Lee `spec/<id>-<name>/` y el diff del commit `feat(<name>)` (`git show --stat HEAD~1..HEAD` o el que corresponda). No leas el razonamiento del implementador.

Comprueba:

1. Cada criterio R1…Rn está implementado **y** su test lo comprueba de verdad (no solo que existe).
2. Nada fuera del spec: features extra, cambios de contrato no aprobados, código muerto.
3. Errores y casos límite del `design.md` tratados.
4. Decisiones nuevas reflejadas en `docs/DECISIONS.md`.
5. Riesgos: seguridad, secretos, migraciones irreversibles, rendimiento obvio.
6. Si existe `progress/test-amendments_<name>.md`: cada enmienda de un test congelado arregla lo que dice su motivo y **no ablanda** lo que el test comprueba (aserciones quitadas o relajadas, casos borrados, mocks nuevos sobre lo que se prueba). Una enmienda que ablanda es un hallazgo bloqueante.

## Salida

Escribe `progress/diffreview_<name>.md`:

```
# Revisión del diff · <id> · <name>

Veredicto: APROBADO | CAMBIOS

## Hallazgos
- [bloqueante|menor] <archivo:línea> — <qué y por qué>
```

`spec.mjs done` exige este fichero con veredicto APROBADO (o `--sin-revision` por decisión del dev).

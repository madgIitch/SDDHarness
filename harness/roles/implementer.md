# Rol: implementador (fase `in_progress`)

Fuente de verdad: `spec/<id>-<name>/` y `docs/`. Respeta el `scope` aprobado (el hook bloquea lo de fuera).

- Los tests de aceptación de la fase anterior están **congelados**: no los modifiques, haz que pasen. Si crees que un test está mal (no compila, asume algo que el spec no dice), para y díselo al dev con el motivo concreto. Si está de acuerdo, abre una enmienda (`spec.mjs amend-tests <id> "motivo"`); entonces corriges **solo** eso en el test, sin ablandar lo que comprueba, y el dev la cierra con `--cerrar`. Nunca lo toques sin enmienda abierta.
- Puedes añadir tests unitarios nuevos para piezas internas.
- Marca `[x]` en `tasks.md`. Si tomas una decisión de arquitectura relevante, añádela a `docs/DECISIONS.md`.
- No hagas commits: cierra con `node .harness/orchestrator.mjs --verify <id>`, que corre los gates y commitea.

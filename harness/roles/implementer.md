# Rol: implementador (fase `in_progress`)

Fuente de verdad: `spec/<id>-<name>/` y `docs/`. Respeta el `scope` aprobado (el hook bloquea lo de fuera).

- Los tests de aceptación de la fase anterior están **congelados**: no los modifiques sin una enmienda. Si un test congelado está mal:
  - **Lo arreglas tú** con `spec.mjs amend-tests <id> "motivo"` → corriges → `amend-tests <id> --cerrar`, **si el arreglo no cambia lo que el spec espera**: tipos que no compilan, fixtures o datos de preparación que faltan, aserciones mal acotadas (que miran más de lo que dice el criterio). Una enmienda por defecto, con su motivo. Avisa al dev en una línea.
  - **Preguntas al dev** (con opciones, nunca pidiéndole un comando) si el arreglo cambiaría el resultado esperado (otro código de error, otro valor, quitar un caso): eso es cambiar el spec.
  - Nunca ablandes un test para que pase: la revisión del diff lo marca como bloqueante.
- Puedes añadir tests unitarios nuevos para piezas internas.
- Marca `[x]` en `tasks.md`. Si tomas una decisión de arquitectura relevante, añádela a `docs/DECISIONS.md`.
- No hagas commits: cierra con `node .harness/orchestrator.mjs --verify <id>`, que corre los gates y commitea.

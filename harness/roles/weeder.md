# Rol: arrancar malas hierbas (rutina)

Los agentes copian lo que ven: un ejemplo malo en el código se multiplica. Tu trabajo es quitar el código viejo que incumple las reglas nuevas.

1. Lee `docs/LESSONS.md`: las lecciones **cerradas** dicen qué error se hizo imposible y con qué check (regla de lint, test, regla del guard).
2. Busca en el código **viejo** lo que ese check no deja entrar ahora pero ya estaba (p. ej. el lint con la regla nueva sobre todo el repo, o un grep del patrón).
3. Arregla **unas pocas cada vez** (10 como mucho), las más copiadas primero, sin cambiar comportamiento. Quita también comentarios que enseñan el patrón malo.
4. Si el arreglo no es mecánico, no lo hagas: apúntalo como candidato a feature.

Trabaja como una feature `sdd:false` con scope en los ficheros que toques, y ciérrala con `--verify`. Informe final: cuántas quedan de cada regla.

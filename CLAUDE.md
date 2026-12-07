# Billio — règles de travail

## Tests : uniquement ceux qui touchent le code modifié

Lancer les tests qui exercent le code qu'on vient de changer, pas toute la batterie par réflexe.

| Ce qui a changé | Ce qu'on lance |
|---|---|
| Interface seule (`src/components`, `src/pages`, CSS) | Les tests vitest de ces composants ou pages, `src/lib/tests/css.test.ts` si du CSS a changé, `bunx tsc -b --noEmit`, `bunx eslint` sur les fichiers modifiés. **Pas** de tests SQL. |
| Logique (`src/lib/**`) | Les tests vitest de ces modules (`src/lib/tests/<module>.test.ts`), plus ceux des modules qui les importent. |
| Base de données (`supabase/migrations`) | Le `supabase/tests/run_<sujet>.sh` de la migration concernée (cluster local jetable, jamais la base de production). |
| Worker (`worker/**`) | Les tests vitest du worker concerné. |

- Tout nouveau code arrive avec ses propres tests, et ce sont ces tests-là qu'on lance.
- La suite vitest complète ne se lance que si un module partagé par beaucoup de pages a changé (par ex. `DataTable`, `src/lib/invoice-status.ts`).
- Avant un push : `bunx tsc -b --noEmit` et `bun run build` (ils couvrent tout le code modifié), en plus des tests ciblés ci-dessus.

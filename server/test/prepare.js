// npm runs this once before the tests. The test files run side by side: on a fresh clone each would write the made-up
// statements itself, and one could read a file another was still writing.
import { syntheticReady } from './import-fixtures.js';

const problem = syntheticReady();
if (problem) console.log(problem);

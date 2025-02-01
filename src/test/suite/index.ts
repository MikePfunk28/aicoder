import * as path from 'path';
import Mocha from 'mocha';
import glob from 'glob';
import { promisify } from 'util';

export async function run(): Promise<void> {
    const mocha = new Mocha({
        ui: 'tdd',
        color: true
    });

    const testsRoot = path.resolve(__dirname, '../extension.test.ts');
    const globPromise = promisify(glob);

    try {
        const files = await globPromise('../../test/extension.test.ts', { 
            cwd: testsRoot
        });

        if (files.length === 0) {
            throw new Error(`No test files found in: ${testsRoot}`);
        }

        files.forEach(f => mocha.addFile(path.resolve(testsRoot, f)));

        return new Promise((resolve, reject) => {
            mocha.run(failures => {
                if (failures > 0) {
                    reject(new Error(`${failures} tests failed.`));
                } else {
                    resolve();
                }
            });
        });
    } catch (err) {
        console.error('Error running tests:', err);
        throw err;
    }
}
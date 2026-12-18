// Standalone compiler using the pure-JS `solc` npm package, bypassing
// Hardhat's own compile task (which tries to download a native solc
// binary from binaries.soliditylang.org - blocked by this sandbox's
// network allowlist). Resolves imports from node_modules manually.
// Writes artifacts in Hardhat's own artifacts/ layout so hardhat-ethers'
// getContractFactory() picks them up transparently.
const fs = require('fs');
const path = require('path');
const solc = require('solc');

const root = __dirname;

function findImport(importPath) {
  const candidates = [
    path.join(root, 'node_modules', importPath),
    path.join(root, importPath),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return { contents: fs.readFileSync(c, 'utf8') };
    }
  }
  return { error: 'File not found: ' + importPath };
}

function compileFile(relPath, contractNames) {
  const source = fs.readFileSync(path.join(root, relPath), 'utf8');
  const input = {
    language: 'Solidity',
    sources: { [relPath]: { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }));
  if (output.errors) {
    const fatal = output.errors.filter((e) => e.severity === 'error');
    if (fatal.length) {
      console.error(JSON.stringify(fatal, null, 2));
      process.exit(1);
    }
  }
  for (const name of contractNames) {
    const c = output.contracts[relPath][name];
    const dir = path.join(root, 'artifacts', relPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, name + '.json'),
      JSON.stringify(
        {
          _format: 'hh-sol-artifact-1',
          contractName: name,
          sourceName: relPath,
          abi: c.abi,
          bytecode: '0x' + c.evm.bytecode.object,
          deployedBytecode: '0x' + c.evm.deployedBytecode.object,
          linkReferences: {},
          deployedLinkReferences: {},
        },
        null,
        2,
      ),
    );
    console.log('Compiled', relPath, '::', name, '-> artifacts/' + relPath + '/' + name + '.json');
  }
}

compileFile('contracts/VantoraStaking.sol', ['VantoraStaking']);
compileFile('contracts/VantoraToken.sol', ['VantoraToken']);
compileFile('contracts/test/FeeOnTransferToken.sol', ['FeeOnTransferToken']); // test-only mock, never deployed

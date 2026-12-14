import ext from '../dist/index.js';

const tools = [];
ext({registerTool: (definition) => tools.push(definition)});
console.log(
	'registered:',
	tools.map((tool) => `${tool.name}(${Object.keys(tool.parameters.properties).join(',')})`).join(' '),
);

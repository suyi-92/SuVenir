import ts from 'typescript';

/** Deliberately bounded checks; source strings and read-only DOM observations are not violations. */
export function inspectOwnership(entries){
 const findings=[],overflowClasses=new Set();
 const report=(file,line,message)=>findings.push({file,line,message});
 for(const {file,text} of entries.filter(entry=>entry.file.endsWith('.css'))){
  const clean=text.replace(/\/\*[\s\S]*?\*\//g,comment=>comment.replace(/[^\n]/g,' '));
  for(const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
   const selector=match[1].trim(),body=match[2],line=clean.slice(0,match.index+match[1].indexOf(selector)).split('\n').length;
   const privateClasses=[...selector.matchAll(/\.ui-([\w-]+)/g)].map(value=>value[1]).filter(value=>value!=='scroll-area');
   if(privateClasses.length)report(file,line,`Page CSS targets private core structure (${privateClasses.join(', ')}); use owned layout or a semantic prop.`);
   if(/\boverflow(?:-[xy])?\s*:[^;}]*\b(?:auto|scroll)\b/.test(body)){
    for(const part of selector.split(',')){
     // Only a simple terminal app class can be related to literal JSX reliably.
     const owner=part.trim().match(/^\.([\w-]+)$/);
     if(owner&&!owner[1].startsWith('ui-'))overflowClasses.add(owner[1]);
    }
   }
  }
 }
 for(const {file,text} of entries.filter(entry=>entry.file.endsWith('.tsx'))){
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),managed=new Set(),tainted=new Set();
  const at=(node,message)=>report(file,source.getLineAndCharacterOfPosition(node.getStart(source)).line+1,message);
  const literal=node=>node&&(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))?node.text:undefined;
  for(const statement of source.statements)if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)){
   const id=statement.moduleSpecifier.text;
   if(id==='@mono-ui/core'&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings))for(const item of statement.importClause.namedBindings.elements)managed.add(item.name.text);
   if(/packages\/(core|ui)\/src|@mono-ui\/core\/(src|dist)\/.+\.(t|j)sx?$/.test(id))at(statement,'Import the public @mono-ui/core API, not component source internals.');
  }
  function privateTarget(node){
   if(!node)return false;
   if(ts.isIdentifier(node))return tainted.has(node.text);
   if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)||ts.isAsExpression(node)||ts.isParenthesizedExpression(node)||ts.isNonNullExpression(node))return privateTarget(node.expression);
   if(ts.isCallExpression(node)){
    const method=ts.isPropertyAccessExpression(node.expression)?node.expression.name.text:'';
    if(['querySelector','querySelectorAll','closest','matches'].includes(method)){
     const selector=literal(node.arguments[0]);
     if(selector&&/\.ui-(?!scroll-area\b)[\w-]+/.test(selector))return true;
    }
    return privateTarget(node.expression);
   }
   if(ts.isConditionalExpression(node))return privateTarget(node.whenTrue)||privateTarget(node.whenFalse);
   if(ts.isBinaryExpression(node))return privateTarget(node.left)||privateTarget(node.right);
   return false;
  }
  function collect(node){if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&privateTarget(node.initializer))tainted.add(node.name.text);ts.forEachChild(node,collect);}
  for(let pass=0;pass<3;pass++)collect(source);
  function visit(node){
   if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
    const tag=node.tagName.getText(source);
    if(['button','input','textarea','select','dialog','details','summary'].includes(tag))at(node,`Raw <${tag}> duplicates a managed primitive; compose the shared component or extend it.`);
    for(const attribute of node.attributes.properties)if(ts.isJsxAttribute(attribute)){
     const name=attribute.name.getText(source),value=attribute.initializer&&ts.isJsxExpression(attribute.initializer)?literal(attribute.initializer.expression):literal(attribute.initializer);
     if(managed.has(tag)&&['className','style'].includes(name))at(attribute,'A shared component is being visually overridden; prefer a semantic prop or shared variant.');
     if(name==='role'&&value==='button'&&!managed.has(tag))at(attribute,'A custom button role bypasses the shared Button implementation.');
     if(name==='className'&&value){
      const classes=value.split(/\s+/),owners=classes.filter(value=>overflowClasses.has(value));
      if(owners.length&&!classes.includes('ui-scroll-area'))at(attribute,`Declared CSS scroll owner (${owners.join(', ')}) is missing the public ui-scroll-area marker (requires ThemeProvider).`);
     }
    }
   }
   if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isPropertyAccessExpression(node.left)&&privateTarget(node.left.expression))at(node,'Page code mutates private core DOM; use an owned anchor or a documented ref/API.');
   if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&privateTarget(node.expression.expression)){
    const method=node.expression.name.text;
    if(['focus','scrollTo','scrollIntoView','setAttribute','removeAttribute','toggleAttribute','addEventListener','setProperty','removeProperty','add','remove','toggle','replace'].includes(method))at(node,'Page code changes private core DOM interaction/style; use a documented ref/API.');
   }
   ts.forEachChild(node,visit);
  }
  visit(source);
 }
 return findings;
}

// Backup completo do Firestore do projeto Fazendawm (Cockpit Agro), com checkpoint.
// Lê TODAS as coleções e subcoleções (incluindo documentos virtuais em artifacts),
// salvando um arquivo parcial por coleção.
// Se falhar no meio (ex.: cota), rodar de novo retoma só das coleções que faltam,
// sem reler as que já foram baixadas hoje.
// Uso: chave da conta de serviço como "chave.json" nesta pasta, depois: node backup.js
// Para forçar reler tudo do zero: node backup.js --novo
// A chave nunca sai do seu computador. Não compartilhe o arquivo chave.json.

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, Timestamp, GeoPoint, DocumentReference } = require('firebase-admin/firestore');
const fs = require('fs');
const path = require('path');

const chave = path.join(__dirname, 'chave.json');
if (!fs.existsSync(chave)) {
  console.error('ERRO: nao achei o arquivo chave.json nesta pasta.');
  console.error('Baixe em: Firebase Console > Configuracoes > Configuracoes do projeto > Contas de servico > Gerar nova chave privada.');
  console.error('Renomeie o arquivo baixado para chave.json e coloque aqui, ao lado do backup.js.');
  process.exit(1);
}

initializeApp({ credential: cert(require(chave)) });
const db = getFirestore();

const hoje = new Date().toISOString().slice(0, 10);
const pastaParciais = path.join(__dirname, `parciais-${hoje}`);
fs.mkdirSync(pastaParciais, { recursive: true });
const forcarNovo = process.argv.includes('--novo');

function serializar(valor) {
  if (valor === null || valor === undefined) return valor;
  if (valor instanceof Timestamp) return { __tipo: 'timestamp', valor: valor.toDate().toISOString() };
  if (valor instanceof GeoPoint) return { __tipo: 'geopoint', latitude: valor.latitude, longitude: valor.longitude };
  if (valor instanceof DocumentReference) return { __tipo: 'referencia', caminho: valor.path };
  if (Array.isArray(valor)) return valor.map(serializar);
  if (typeof valor === 'object') {
    const saida = {};
    for (const [k, v] of Object.entries(valor)) saida[k] = serializar(v);
    return saida;
  }
  return valor;
}

let totalDocs = 0;

async function exportarColecao(ref) {
  const snap = await ref.get();
  const docs = {};
  const vistos = new Set();

  for (const doc of snap.docs) {
    vistos.add(doc.id);
    totalDocs++;
    const item = { dados: serializar(doc.data()) };
    const subcolecoes = await doc.ref.listCollections();
    if (subcolecoes.length) {
      item.subcolecoes = {};
      for (const sub of subcolecoes) {
        item.subcolecoes[sub.id] = await exportarColecao(sub);
      }
    }
    docs[doc.id] = item;
  }

  // Documentos virtuais (sem campos, mas com subcolecoes — comum em artifacts/...)
  if (ref.path === 'artifacts' || ref.path.startsWith('artifacts/') || snap.empty) {
    const docRefs = await ref.listDocuments();
    for (const docRef of docRefs) {
      if (vistos.has(docRef.id)) continue;
      const subcolecoes = await docRef.listCollections();
      if (!subcolecoes.length) continue;
      totalDocs++;
      const item = { dados: null, virtual: true, subcolecoes: {} };
      for (const sub of subcolecoes) {
        item.subcolecoes[sub.id] = await exportarColecao(sub);
      }
      docs[docRef.id] = item;
    }
  }

  console.log(`  ${ref.path}: ${Object.keys(docs).length} documento(s)`);
  return docs;
}

(async () => {
  if (process.argv.includes('--test')) {
    console.log('Testando 1 leitura simples em users...');
    const s = await db.collection('users').limit(1).get();
    console.log('Leitura OK! Docs retornados:', s.size);
    return;
  }
  console.log('Listando colecoes do Firestore...');
  const colecoes = await db.listCollections();
  console.log('Colecoes encontradas:', colecoes.map(c => c.id).join(', '));

  const backup = { projeto: 'Fazendawm', geradoEm: new Date().toISOString(), colecoes: {} };
  const falhas = [];

  for (const col of colecoes) {
    const parcial = path.join(pastaParciais, `${col.id}.json`);
    if (!forcarNovo && fs.existsSync(parcial)) {
      console.log(`[checkpoint] ${col.id}: ja baixada hoje, reaproveitando sem reler.`);
      backup.colecoes[col.id] = JSON.parse(fs.readFileSync(parcial, 'utf8'));
      continue;
    }
    try {
      console.log(`Baixando ${col.id}...`);
      const dados = await exportarColecao(col);
      fs.writeFileSync(parcial, JSON.stringify(dados, null, 2), 'utf8');
      backup.colecoes[col.id] = dados;
      console.log(`[ok] ${col.id} salva em parciais-${hoje}/${col.id}.json`);
    } catch (e) {
      console.error(`[FALHA] ${col.id}: ${e.code || ''} ${e.message}`);
      falhas.push(col.id);
    }
  }

  if (falhas.length) {
    console.log('');
    console.log(`INCOMPLETO: faltaram as colecoes: ${falhas.join(', ')}`);
    console.log('As que deram certo ficaram salvas na pasta de parciais.');
    console.log('Rode "node backup.js" de novo mais tarde: ele retoma so das que faltam.');
    process.exit(2);
  }

  const arquivo = path.join(__dirname, `backup-fazenda-${hoje}.json`);
  fs.writeFileSync(arquivo, JSON.stringify(backup, null, 2), 'utf8');
  const mb = (fs.statSync(arquivo).size / 1024 / 1024).toFixed(2);
  console.log('');
  console.log(`PRONTO: ${arquivo}`);
  console.log(`Documentos lidos nesta execucao: ${totalDocs}`);
  console.log(`Tamanho: ${mb} MB`);
  console.log('Guarde esse arquivo no Drive. A chave.json fica so no seu computador.');
})().catch((e) => {
  console.error('ERRO no backup:', e.code || '', e.message);
  process.exit(1);
});

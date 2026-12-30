import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ROLES,
    TRASH_RETENTION_DAYS,
    resolveUserRole,
    canAccessModule,
    canWrite,
    buildAuditStamp,
    buildTrashEntry,
    isTrashRestorable,
    evaluateSupplyItem,
    summarizeSupplies,
    paginateItems
} from '../core-platform.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Critério 1: Auditoria registra autor/horário/antes/depois e lixeira permite restaurar por 30 dias', () => {
    const user = { displayName: 'Wilkson de Jesus', email: 'wilkson@fazendawm.com' };
    const agora = new Date(2026, 11, 29, 17, 0, 0);

    const stamp = buildAuditStamp(user, 'UPDATE', { quantidade: 5 }, { quantidade: 4 }, agora);
    assert.equal(stamp.autor_nome, 'Wilkson de Jesus');
    assert.equal(stamp.acao, 'UPDATE');
    assert.deepEqual(stamp.antes, { quantidade: 5 });
    assert.deepEqual(stamp.depois, { quantidade: 4 });
    assert.ok(stamp.quando_iso.startsWith('2026-12-29'));

    const trash = buildTrashEntry({
        modulo: 'Despesas',
        colecao: 'despesas',
        docId: 'd_teste',
        resumo: 'Despesa teste R$ 100,00',
        dados: { Total: 'R$ 100,00', Descrição: 'Teste' },
        user,
        now: agora
    });

    assert.equal(TRASH_RETENTION_DAYS, 30);
    assert.equal(trash.excluido_por, 'Wilkson de Jesus');
    assert.equal(trash.restaurado, false);

    // Restaurável no dia 29 (dentro de 30 dias)
    const dia29 = new Date(agora.getTime() + 29 * 86400000);
    assert.equal(isTrashRestorable(trash, dia29), true);

    // Expirado no dia 31
    const dia31 = new Date(agora.getTime() + 31 * 86400000);
    assert.equal(isTrashRestorable(trash, dia31), false);

    // Já restaurado não pode restaurar de novo
    assert.equal(isTrashRestorable({ ...trash, restaurado: true }, agora), false);
});

test('Critério 2: Papéis de acesso bloqueiam financeiro/despesas para operacional e bloqueiam visitante sem login', () => {
    const rolesMap = {
        'socio@fazendawm.com': 'dono',
        'vaqueiro@fazendawm.com': 'operacional',
        'visitante@fazendawm.com': 'leitura'
    };

    const roleDono = resolveUserRole({ email: 'socio@fazendawm.com', isAnonymous: false }, rolesMap);
    const roleOp = resolveUserRole({ email: 'vaqueiro@fazendawm.com', isAnonymous: false }, rolesMap);
    const roleLeitura = resolveUserRole({ email: 'visitante@fazendawm.com', isAnonymous: false }, rolesMap);
    const roleAnon = resolveUserRole({ isAnonymous: true }, rolesMap);
    const roleNull = resolveUserRole(null, rolesMap);

    assert.equal(roleDono, ROLES.DONO);
    assert.equal(roleOp, ROLES.OPERACIONAL);
    assert.equal(roleLeitura, ROLES.LEITURA);
    assert.equal(roleAnon, null);
    assert.equal(roleNull, null);

    // Operacional vê leite, rebanho e checklist, mas NÃO vê financeiro, despesas nem lixeira
    assert.equal(canAccessModule(roleOp, 'leite'), true);
    assert.equal(canAccessModule(roleOp, 'rebanho'), true);
    assert.equal(canAccessModule(roleOp, 'checklist'), true);
    assert.equal(canAccessModule(roleOp, 'financeiro'), false);
    assert.equal(canAccessModule(roleOp, 'despesas'), false);
    assert.equal(canAccessModule(roleOp, 'lixeira'), false);

    // Sem login não acessa nada
    assert.equal(canAccessModule(null, 'rebanho'), false);
    assert.equal(canAccessModule(null, 'financeiro'), false);

    // Somente leitura não pode escrever
    assert.equal(canWrite(roleDono), true);
    assert.equal(canWrite(roleOp), true);
    assert.equal(canWrite(roleLeitura), false);

    // Regras de servidor existem e bloqueiam acesso anônimo
    const rules = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
    assert.match(rules, /sign_in_provider != 'anonymous'/);
    assert.match(rules, /match \/despesas\/\{docId\}/);
    assert.match(rules, /allow read, write: if isOwner\(\)/);
});

test('Critério 3: KPI do Checklist = Dashboard (10 permanentes + 3 variáveis = 13) e alerta pelo mínimo próprio do item', () => {
    const itens = [
        // 10 permanentes
        { id: '1', nome: 'Seringa 10ml', categoria: 'permanente', quantidade: 15, estoqueMinimo: 20, unidade: 'unid' }, // crítico (15 <= 20)
        { id: '2', nome: 'Detergente', categoria: 'permanente', quantidade: 2, estoqueMinimo: 1, unidade: 'litros' }, // alerta (2 > 1, NÃO crítico!)
        { id: '3', nome: 'Papel Toalha', categoria: 'permanente', quantidade: 5, estoqueMinimo: 2, unidade: 'rolos' }, // ok
        { id: '4', nome: 'Vacina Aftosa', categoria: 'permanente', quantidade: 10, estoqueMinimo: 2, unidade: 'frascos', validade: '2026-12-01' }, // vencida
        ...Array.from({ length: 6 }, (_, i) => ({
            id: `p_${i + 5}`, nome: `Perm ${i + 5}`, categoria: 'permanente', quantidade: 10, estoqueMinimo: 2, unidade: 'sacos'
        })),
        // 3 variáveis
        { id: 'v1', nome: 'Arame Farpado', categoria: 'variavel', quantidade: 1, estoqueMinimo: 2, unidade: 'rolos' }, // crítico
        { id: 'v2', nome: 'Mourões', categoria: 'variavel', quantidade: 25, estoqueMinimo: 5, unidade: 'unid' }, // ok
        { id: 'v3', nome: 'Cal Virgem', categoria: 'variavel', quantidade: 8, estoqueMinimo: 2, unidade: 'sacos' } // ok
    ];

    const resumo = summarizeSupplies(itens, new Date(2026, 11, 29));
    assert.equal(resumo.total, 13);
    assert.equal(resumo.permanentes, 10);
    assert.equal(resumo.variaveis, 3);
    assert.equal(resumo.criticos, 2); // Seringa (15 <= 20) e Arame (1 <= 2)
    assert.equal(resumo.vencidos, 1); // Vacina vencida

    // Item acima do próprio mínimo (Detergente: 2 > 1) NÃO gera alerta crítico
    const det = evaluateSupplyItem(itens[1]);
    assert.notEqual(det.status, 'critico');

    // Paginação funciona para listas longas
    const page1 = paginateItems(Array.from({ length: 75 }, (_, i) => i), 30, 30);
    assert.equal(page1.showing, 30);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextLimit, 60);
});

test('Critério 4: Todos os 7 HTMLs têm sintaxe ESM válida, login protegido e dashboard sem corte de valores', () => {
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.match(indexHtml, /id="modal-lixeira-auditoria"/);
    assert.match(indexHtml, /break-words/);
    assert.match(indexHtml, /data-role-module="financeiro"/);

    const regHtml = fs.readFileSync(path.join(rootDir, 'registro_animais.html'), 'utf8');
    assert.match(regHtml, /fazerLoginGoogleRebanho/);
    assert.match(regHtml, /id="conteudo-principal" class="hidden/);

    const htmlFiles = [
        'index.html',
        'leite_colaborativo.html',
        'despesas.html',
        'financeiro.html',
        'registro_animais.html',
        'venda_ovos.html',
        'checklist.html'
    ];

    for (const file of htmlFiles) {
        const html = fs.readFileSync(path.join(rootDir, file), 'utf8');
        const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
        assert.ok(match, `${file} deve conter <script type="module">`);
        const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
        assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`), `Sintaxe inválida em ${file}`);
    }
});

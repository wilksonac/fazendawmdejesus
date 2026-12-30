import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    DEFAULT_PAYMENT_CONFIG,
    normalizePhoneDigits,
    getCustomerUniqueKey,
    findExistingCustomer,
    searchCustomersFast,
    buildConsolidatedCustomers,
    buildCustomerMergePlan,
    buildOpenReceivablesList,
    detectPartnerSideFromUser,
    normalizeEggProduction,
    summarizeEggProductionMonth
} from '../eggs-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Critério 1: Cliente único por telefone normalizado (não cria cliente novo quando telefone já existe)', () => {
    assert.equal(normalizePhoneDigits('+55 (63) 99234-5678'), '63992345678');
    assert.equal(normalizePhoneDigits('63 992345678'), '63992345678');

    const vendas = [
        { id: 'v1', cliente: 'Willamy', whatsapp: '(63) 99234-5678', status_entrega: 'ENTREGUE', status_pagamento: 'PAGO', valor_total: 60, qtd_cartela_30: 2 },
        { id: 'v2', cliente: 'Wilame', whatsapp: '+55 63 99234-5678', status_entrega: 'ENTREGUE', status_pagamento: 'PAGO', valor_total: 30, qtd_cartela_30: 1 }
    ];

    const consolidados = buildConsolidatedCustomers(vendas, []);
    assert.equal(consolidados.length, 1); // Unificados pelo mesmo telefone!
    assert.equal(consolidados[0].totalPedidos, 2);
    assert.equal(consolidados[0].totalGasto, 90);
    assert.equal(consolidados[0].comprados_30, 3);

    const encontrado = findExistingCustomer(consolidados, { nome: 'Willamy Editado', whatsapp: '63992345678' });
    assert.ok(encontrado);
    assert.equal(encontrado.uniqueKey, 'TEL_63992345678');

    // Busca rápida por nome ou telefone
    assert.equal(searchCustomersFast(consolidados, '99234').length, 1);
    assert.equal(searchCustomersFast(consolidados, 'will').length, 1);
});

test('Critério 2: Mesclar par duplicado (Priscila/PRISCILA ou Gustavo/Guatavo) preserva todas as vendas e fidelidade, com Desfazer', () => {
    const vendas = [
        { id: 's1', cliente: 'Priscila', whatsapp: '(63) 99111-2222', status_entrega: 'ENTREGUE', status_pagamento: 'PAGO', valor_total: 90, qtd_cartela_30: 3 },
        { id: 's2', cliente: 'PRISCILA', whatsapp: '', status_entrega: 'ENTREGUE', status_pagamento: 'PAGO', valor_total: 60, qtd_cartela_30: 2 }
    ];
    const docs = [
        { id: 'c_pri1', nome: 'Priscila', whatsapp: '(63) 99111-2222', ajuste_30: 1, historico_brindes: [{ data: '2026-10-01' }] },
        { id: 'c_pri2', nome: 'PRISCILA', whatsapp: '', ajuste_30: 2, historico_brindes: [] }
    ];

    const consolidados = buildConsolidatedCustomers(vendas, docs);
    assert.equal(consolidados.length, 2); // Uma com telefone, outra sem telefone

    const principal = consolidados.find(c => c.whatsapp);
    const duplicado = consolidados.find(c => !c.whatsapp);

    const plan = buildCustomerMergePlan(principal, duplicado, vendas);
    assert.equal(plan.mergedCustomer.totalPedidos, 2);
    assert.equal(plan.mergedCustomer.totalGasto, 150);
    assert.equal(plan.mergedCustomer.comprados_30, 5);
    assert.equal(plan.mergedCustomer.ajuste_30, 3);
    assert.equal(plan.mergedCustomer.historico_brindes.length, 1);
    assert.equal(plan.salesUpdates.length, 1);
    assert.equal(plan.salesUpdates[0].id, 's2');
    assert.equal(plan.salesUpdates[0].cliente, 'Priscila');

    // Snapshot reversível para Desfazer
    assert.equal(plan.undoSnapshot.salesBefore.length, 1);
    assert.equal(plan.undoSnapshot.salesBefore[0].cliente, 'PRISCILA');
    assert.equal(plan.undoSnapshot.duplicateBefore.nome, 'PRISCILA');
});

test('Critério 3 e 4: Pagamento padrão é PAGO/PIX (não fiado), fiados em aberto mostram valor e idade, autor/lado automático', () => {
    assert.equal(DEFAULT_PAYMENT_CONFIG.status_pagamento, 'PAGO');
    assert.equal(DEFAULT_PAYMENT_CONFIG.forma_pagamento, 'PIX');

    const vendas = [
        { id: 'f1', cliente: 'João', data_entrega: '2026-12-10', status_entrega: 'ENTREGUE', status_pagamento: 'PENDENTE', valor_total: 60 },
        { id: 'f2', cliente: 'Maria', data_entrega: '2026-12-25', status_entrega: 'ENCOMENDADO', status_pagamento: 'PENDENTE', valor_total: 30 },
        { id: 'p1', cliente: 'Ana', data_entrega: '2026-12-20', status_entrega: 'ENTREGUE', status_pagamento: 'PAGO', valor_total: 90 },
        { id: 'c1', cliente: 'Cancelado', data_entrega: '2026-12-01', status_entrega: 'CANCELADO', status_pagamento: 'PENDENTE', valor_total: 30 }
    ];

    const fiados = buildOpenReceivablesList(vendas, new Date(2026, 11, 29, 12, 0, 0));
    assert.equal(fiados.count, 2);
    assert.equal(fiados.totalValor, 90);
    assert.equal(fiados.items[0].cliente, 'João');
    assert.equal(fiados.items[0].idadeDias, 19);
    assert.equal(fiados.items[1].cliente, 'Maria');
    assert.equal(fiados.items[1].idadeDias, 4);

    assert.equal(detectPartnerSideFromUser({ displayName: 'Wilkson de Jesus' }).lado, 'WILKSON_JOSY');
    assert.equal(detectPartnerSideFromUser({ displayName: 'Norma Silva' }).lado, 'NORMA_JARDEILSON');
});

test('Extra: Produção diária de ovos normaliza e consolida o mês corretamente', () => {
    const prods = [
        normalizeEggProduction('2026-12-27', { data: '2026-12-27', quantidade_ovos: 95, obs: 'Coleta normal' }),
        normalizeEggProduction('2026-12-28', { data: '2026-12-28', quantidade_ovos: 115 })
    ];
    assert.equal(prods[0].cartelas30, 3);
    assert.equal(prods[0].ovosAvulsos, 5);

    const resumo = summarizeEggProductionMonth(prods, 2026, 11);
    assert.equal(resumo.totalOvos, 210);
    assert.equal(resumo.cartelas30, 7);
    assert.equal(resumo.diasLancados, 2);
    assert.equal(resumo.mediaDia, 105);
});

test('Validação estrutural: venda_ovos.html contém controles novos e sintaxe ESM válida', () => {
    const html = fs.readFileSync(path.join(rootDir, 'venda_ovos.html'), 'utf8');
    assert.match(html, /id="card-producao-diaria-ovos"/);
    assert.match(html, /id="formProducaoOvos"/);
    assert.match(html, /id="card-fiados-abertos"/);
    assert.match(html, /id="modal-mesclar-clientes"/);
    assert.match(html, /id="btn-desfazer-mesclagem"/);
    assert.match(html, /<option value="PAGO" selected>/);

    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match);
    assert.match(match[1], /from\s+["']\.\/eggs-utils\.js["']/);
    const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
    assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`));
});

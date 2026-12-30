import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeDespesa } from '../finance-utils.js';
import { enrichExpense } from '../expenses-utils.js';
import { normalizeMilkEntry } from '../milk-utils.js';
import {
    SEVERITY,
    getMonthKey,
    getDefaultCutoffIso,
    createDraftEntry,
    transitionDraftStatus,
    buildArchiveEntry,
    buildUnifiedInbox,
    buildMonthlyInboxReport,
    exportMonthlyReportText,
    evaluateMonthClosing,
    buildCloseMonthPayload,
    buildReopenMonthPayload,
    isDateInClosedMonth
} from '../inbox-closing-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Critério 1 e 2: Caixa do dia a dia mostra só pendências acionáveis do mês corrente; histórico vai para Saneamento Agrupado; zero falso positivo', () => {
    const refHoje = new Date(2026, 11, 29, 12, 0, 0); // 29/12/2026

    // 27 dias de leite lançados, 1 faltante (28/12)
    const leite = [];
    for (let d = 1; d <= 27; d++) {
        const iso = `2026-12-${String(d).padStart(2, '0')}`;
        leite.push(normalizeMilkEntry(iso, { Data: iso, Manha: 150, Tarde: 100, Producao_Total: 250, Preco_Venda: 2.5 }));
    }

    // 1 despesa vencida no mês + 1 despesa antiga anterior ao corte (nov/2026)
    const despesas = [
        enrichExpense(normalizeDespesa('d1', {
            Data: '10/12/2026', Categoria: 'Estrutura', 'Sub Categoria': 'Energia Elétrica',
            Descrição: 'Energia Dezembro', Total: 'R$ 600,00', StatusPagamento: 'A PAGAR', Vencimento: '2026-12-15'
        })),
        enrichExpense(normalizeDespesa('d_old', {
            Data: '10/11/2026', Categoria: 'Estrutura', 'Sub Categoria': 'Combustível',
            Descrição: 'Diesel Novembro', Total: 'R$ 400,00', StatusPagamento: 'PAGO'
        }))
    ];

    // 34 vacas com data N/D + 3 lactações >450d + 1 vaca já marcada data_desconhecida + 1 bezerro recente sexo A CONFIRMAR + 4 antigos sem sexo
    const animaisAtivos = [
        ...Array.from({ length: 34 }, (_, i) => ({ id: `ND_${i + 1}`, tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO' })),
        { id: 'L1', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO', data_evento: '2023-10-10' },
        { id: 'L2', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO', data_evento: '2024-12-18' },
        { id: 'S1', tipo: 'FEMEA', status_produtivo: 'SECA', data_evento: '2025-01-18' },
        { id: 'DESC_1', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO', data_desconhecida: true }, // NÃO deve gerar pendência!
        { id: 'F097', tipo: 'A CONFIRMAR', status_produtivo: 'ATIVO', nascimento: '2026-12-20' }, // recente -> ATENÇÃO
        ...Array.from({ length: 4 }, (_, i) => ({ id: `OLD_S_${i}`, tipo: '', status_produtivo: 'ATIVO', nascimento: '2025-05-01' }))
    ];

    // Animais baixados/vendidos (NÃO devem poluir a caixa diária!)
    const animaisBaixados = [
        { id: '402', status_produtivo: 'VENDIDO' },
        { id: 'F071', status_produtivo: 'MORTO' }
    ];

    // 1 fiado recente (dez/2026) + 2 fiados antigos (out/2026)
    const vendasOvos = [
        { id: 'o1', cliente: 'Gustavo', data_entrega: '2026-12-15', status_entrega: 'ENTREGUE', status_pagamento: 'PENDENTE', valor_total: 60, responsavel: 'WILKSON_JOSY' },
        { id: 'o_old1', cliente: 'Eliene', data_entrega: '2026-10-05', status_entrega: 'ENTREGUE', status_pagamento: 'PENDENTE', valor_total: 30 },
        { id: 'o_old2', cliente: 'Osvaldo', data_entrega: '2026-10-12', status_entrega: 'ENTREGUE', status_pagamento: 'PENDENTE', valor_total: 60 }
    ];

    // Clientes duplicados
    const clientesOvos = [
        { uniqueKey: 'k1', nome: 'Priscila', whatsapp: '63991112222' },
        { uniqueKey: 'k2', nome: 'PRISCILA', whatsapp: '' }
    ];

    // Amostra de teste do Banco (13 itens out-nov/2025) -> ZERO pendência!
    const extratosBancarios = Array.from({ length: 13 }, (_, i) => ({
        docId: `bank_${i}`, Data: '15/10/2025', Valor: '-28.000,00', conciliado: false
    }));

    const inbox = buildUnifiedInbox({
        leite,
        despesas,
        animaisAtivos,
        animaisBaixados,
        vendasOvos,
        clientesOvos,
        extratosBancarios,
        rascunhos: [],
        divergencias: [],
        archivedMap: {},
        cutoffDateIso: getDefaultCutoffIso(2026, 11),
        year: 2026,
        month: 11,
        referenceDate: refHoje
    });

    // Antes do ajuste, esses mesmos dados geravam 34 + 3 + 5 + 2 + 3 + 1 + 1 = 49+ cards individuais!
    // Agora a caixa do dia a dia tem APENAS 4 itens acionáveis (2 críticas + 2 atenção)!
    assert.equal(inbox.counts.totalActionable, 4);
    assert.equal(inbox.counts.critica, 2); // Leite 28/12 + Despesa vencida Dezembro
    assert.equal(inbox.counts.atencao, 2); // Bezerro F097 + Fiado Gustavo (dez/2026)

    // Ordenação: críticas vêm ANTES de atenção
    assert.equal(inbox.actionableItems[0].severidade, SEVERITY.CRITICA);
    assert.equal(inbox.actionableItems[1].severidade, SEVERITY.CRITICA);
    assert.equal(inbox.actionableItems[2].severidade, SEVERITY.ATENCAO);

    // Saneamento agrupado em 7 grupos (incluindo baixas sem data e vendas sem valor estruturado, espelhando o Saneamento do Rebanho)
    assert.equal(inbox.counts.saneamentoGroups, 7);
    const grpND = inbox.sanitationGroups.find(g => g.id === 'SAN_DATA_ND');
    assert.equal(grpND.count, 34); // DESC_1 (data_desconhecida) ficou fora!
    assert.ok(!grpND.items.some(i => i.id === 'DESC_1'));

    // Animais baixados e amostra do Banco NÃO geraram pendência nenhuma
    assert.ok(!inbox.actionableItems.some(i => i.id.includes('402') || i.id.includes('F071')));
    assert.ok(!inbox.actionableItems.some(i => i.id.includes('bank_')));
});

test('Critério 3: Arquivar grupo com justificativa tira da caixa, mantém consultável e não apaga dados de origem', () => {
    const refHoje = new Date(2026, 11, 29, 12, 0, 0);
    const user = { displayName: 'Wilkson', email: 'wilkson@fazendawm.com' };
    const animaisAtivos = Object.freeze([
        Object.freeze({ id: 'ND_1', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO' }),
        Object.freeze({ id: 'ND_2', tipo: 'FEMEA', status_produtivo: 'SECA' })
    ]);

    const archiveEntry = buildArchiveEntry({
        key: 'SAN_DATA_ND',
        titulo: '2 vacas sem data de referência (N/D)',
        modulo: 'Rebanho',
        isGroup: true,
        motivo: 'Histórico anterior a 2026, sem dado confiável',
        user,
        now: refHoje
    });

    const inboxAposArquivar = buildUnifiedInbox({
        animaisAtivos,
        archivedMap: { SAN_DATA_ND: archiveEntry },
        year: 2026,
        month: 11,
        referenceDate: refHoje
    });

    assert.equal(inboxAposArquivar.sanitationGroups.length, 0);
    assert.equal(inboxAposArquivar.archivedEntries.length, 1);
    assert.equal(inboxAposArquivar.archivedEntries[0].motivo, 'Histórico anterior a 2026, sem dado confiável');
    assert.equal(animaisAtivos.length, 2); // Dados de origem intactos!
});

test('Critério 4: Fechar mês sem pendência crítica funciona mesmo com saneamento histórico aberto; crítica do mês trava', () => {
    const user = { displayName: 'Wilkson de Jesus', email: 'wilkson@fazendawm.com' };

    // Sem críticas no mês, mesmo com 34 vacas no saneamento histórico -> fecha limpo!
    const evalLimpo = evaluateMonthClosing({
        year: 2026,
        month: 11,
        actionableItems: [
            { id: 'f1', severidade: SEVERITY.ATENCAO, monthKey: '2026-12', titulo: 'Fiado recente' }
        ]
    });
    assert.equal(evalLimpo.canCloseCleanly, true);
    assert.equal(evalLimpo.requiresJustification, false);

    const fechadoLimpo = buildCloseMonthPayload({ year: 2026, month: 11, user, evaluation: evalLimpo });
    assert.equal(fechadoLimpo.status, 'FECHADO');
    assert.equal(isDateInClosedMonth('2026-12-15', { '2026-12': fechadoLimpo }), true);

    // Com crítica no mês -> bloqueia sem justificativa
    const evalCrit = evaluateMonthClosing({
        year: 2026,
        month: 11,
        actionableItems: [
            { id: 'l1', severidade: SEVERITY.CRITICA, monthKey: '2026-12', dateIso: '2026-12-28', titulo: 'Leite 28/12 faltante' }
        ]
    });
    assert.equal(evalCrit.requiresJustification, true);
    assert.throws(() => buildCloseMonthPayload({ year: 2026, month: 11, user, justificativa: '', evaluation: evalCrit }), /justificativa/i);

    // Reabertura exige motivo e registra auditoria
    const reaberto = buildReopenMonthPayload(fechadoLimpo, { user, motivo: 'Lançar nota atrasada' });
    assert.equal(reaberto.status, 'ABERTO');
    assert.equal(reaberto.historico_reaberturas[0].motivo, 'Lançar nota atrasada');
});

test('Critério 5: Relatório mensal e validação estrutural/sintaxe ESM de pendencias.html', () => {
    const draftFechado = transitionDraftStatus(
        createDraftEntry({ id: 'd2', origem: 'Muse', autor: 'Josy', tipo: 'despesa', resumo: 'Ração 500', now: new Date(2026, 11, 10) }),
        'confirmado',
        { displayName: 'Wilkson' },
        '',
        new Date(2026, 11, 11)
    );
    const rel = buildMonthlyInboxReport({
        pendenciasAbertas: [{ id: '1', modulo: 'Ovos', titulo: 'Fiado', dateIso: '2026-12-05', idadeDias: 24, donoSugerido: 'Wilkson e Josy', valor: 90 }],
        sanitationGroups: [{ id: 'SAN_DATA_ND', count: 34 }],
        rascunhos: [draftFechado],
        year: 2026,
        month: 11
    });
    assert.equal(rel.abertasNoMes.length, 1);
    assert.equal(rel.fechadasNoMes.length, 1);
    assert.equal(rel.envelhecidas.length, 1);
    assert.match(exportMonthlyReportText(rel), /Grupos de saneamento histórico/);

    const html = fs.readFileSync(path.join(rootDir, 'pendencias.html'), 'utf8');
    assert.match(html, /id="input-data-corte"/);
    assert.match(html, /id="sec-saneamento-agrupado"/);
    assert.match(html, /id="sec-arquivados"/);
    assert.match(html, /id="cnt-criticas"/);

    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match);
    const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
    assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

import {
    parseCurrencyBR,
    parseFlexibleDate,
    formatDateBR,
    normalizeDespesa,
    filterByYearMonth,
    summarizeDespesasForMonth,
    normalizeLeiteRecord,
    normalizeEggSale,
    normalizeManualRevenue,
    normalizeBaixaGado,
    consolidateFinancialMonth
} from '../finance-utils.js';

function fakeTimestamp(year, monthIndex, day) {
    const dt = new Date(year, monthIndex, day, 12, 0, 0);
    return { toDate: () => dt };
}

test('Critério 1: Dashboard e Despesas batem em valor e quantidade (dez/2026 e nov/2026) mesmo com Timestamp de edição/importação em dez/2026', () => {
    const rawDespesas = [];

    // 11 despesas reais de dez/2026 somando R$ 5.522,74
    const valoresDez = [500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 522.74];
    valoresDez.forEach((v, idx) => {
        rawDespesas.push({
            id: `dez_${idx + 1}`,
            data: {
                Data: `${String(idx + 1).padStart(2, '0')}/12/2026`,
                Categoria: 'Gado / Rebanho',
                Total: `R$ ${v.toFixed(2).replace('.', ',')}`,
                Timestamp: fakeTimestamp(2026, 11, 20)
            }
        });
    });

    // 17 despesas reais de nov/2026 somando R$ 23.973,36, mas com Timestamp gravado em dez/2026
    const valoresNov = [
        1500, 1500, 1500, 1500, 1500, 1500, 1500, 1500, 1500, 1500,
        1500, 1500, 1500, 1500, 1500, 1000, 473.36
    ];
    valoresNov.forEach((v, idx) => {
        rawDespesas.push({
            id: `nov_${idx + 1}`,
            data: {
                Data: `${String(idx + 1).padStart(2, '0')}/11/2026`,
                Categoria: 'Infraestrutura',
                Total: v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
                Timestamp: fakeTimestamp(2026, 11, 5) // editado/importado em dez/2026
            }
        });
    });

    const normalized = rawDespesas.map(d => normalizeDespesa(d.id, d.data));

    // Dezembro/2026 (mês 11)
    const dashDez = summarizeDespesasForMonth(normalized, 2026, 11);
    const modDespDez = filterByYearMonth(normalized, 2026, 11, 'DataObj');
    assert.equal(dashDez.count, 11);
    assert.equal(modDespDez.length, 11);
    assert.equal(Number(dashDez.total.toFixed(2)), 5522.74);
    assert.equal(Number(modDespDez.reduce((a, d) => a + d.TotalNum, 0).toFixed(2)), 5522.74);
    assert.equal(dashDez.periodLabel, 'Dezembro/2026');

    // Novembro/2026 (mês 10)
    const dashNov = summarizeDespesasForMonth(normalized, 2026, 10);
    const modDespNov = filterByYearMonth(normalized, 2026, 10, 'DataObj');
    assert.equal(dashNov.count, 17);
    assert.equal(modDespNov.length, 17);
    assert.equal(Number(dashNov.total.toFixed(2)), 23973.36);
    assert.equal(Number(modDespNov.reduce((a, d) => a + d.TotalNum, 0).toFixed(2)), 23973.36);
    assert.equal(dashNov.periodLabel, 'Novembro/2026');
});

test('Critério 2: DRE de dez/2026 consolida leite (7.669 L × R$ 2,50 = R$ 19.172,50) e corrige resultado', () => {
    // 28 dias de leite (01-28/12/2026) somando 7.669 L a R$ 2,50
    const rawLeite = [];
    for (let dia = 1; dia <= 27; dia++) {
        rawLeite.push({
            id: `2026-12-${String(dia).padStart(2, '0')}`,
            data: {
                Data: fakeTimestamp(2026, 11, dia),
                Manha: 170,
                Tarde: 100,
                Producao_Total: 270,
                Preco_Venda: 2.5,
                Total_Venda: 675
            }
        });
    }
    // 27 * 270 = 7290 L -> dia 28 completa 7669 L (379 L)
    rawLeite.push({
        id: '2026-12-28',
        data: {
            Data: fakeTimestamp(2026, 11, 28),
            Manha: 200,
            Tarde: 179,
            Producao_Total: 379,
            Preco_Venda: 2.5,
            Total_Venda: 947.5
        }
    });

    const leite = rawLeite.map(r => normalizeLeiteRecord(r.id, r.data));
    const ovos = [
        normalizeEggSale('ovo_1', {
            cliente: 'João',
            status_pagamento: 'PAGO',
            data_pagamento: '2026-12-10',
            valor_total: 1470
        })
    ].filter(Boolean);

    const despesas = [
        normalizeDespesa('d1', { Data: '15/12/2026', Categoria: 'Pecuária', Total: 'R$ 5.522,74' })
    ];

    const dre = consolidateFinancialMonth({
        leite,
        despesas,
        receitasAvulsas: [],
        ovosPagos: ovos,
        baixasGado: [],
        year: 2026,
        month: 11,
        statusOrigens: { leite: 'ok', despesas: 'ok', ovos: 'ok', rebanho: 'ok' }
    });

    assert.equal(dre.leite.dias, 28);
    assert.equal(dre.leite.litros, 7669);
    assert.equal(Number(dre.leite.total.toFixed(2)), 19172.5);
    assert.equal(Number(dre.ovos.total.toFixed(2)), 1470);
    assert.equal(Number(dre.receitaBruta.toFixed(2)), 20642.5);
    assert.equal(Number(dre.totalDespesas.toFixed(2)), 5522.74);
    assert.equal(Number(dre.resultadoLiquido.toFixed(2)), 15119.76);
    assert.ok(dre.resultadoLiquido > 0);
});

test('Critério 3: Editar lançamento de leite na origem reflete no DRE sem duplicar', () => {
    const recordsMap = new Map([
        ['2026-12-01', { Data: fakeTimestamp(2026, 11, 1), Manha: 150, Tarde: 100, Producao_Total: 250, Preco_Venda: 2.5 }],
        ['2026-12-02', { Data: fakeTimestamp(2026, 11, 2), Manha: 160, Tarde: 100, Producao_Total: 260, Preco_Venda: 2.5 }]
    ]);

    const lerDRE = () => {
        const leite = Array.from(recordsMap.entries()).map(([id, raw]) => normalizeLeiteRecord(id, raw));
        return consolidateFinancialMonth({
            leite,
            despesas: [],
            receitasAvulsas: [],
            ovosPagos: [],
            baixasGado: [],
            year: 2026,
            month: 11
        });
    };

    const antes = lerDRE();
    assert.equal(antes.leite.dias, 2);
    assert.equal(antes.leite.litros, 510);
    assert.equal(antes.leite.total, 1275);

    // Edita o dia 2026-12-02 no módulo Leite Colaborativo (setDoc com mesmo ID)
    recordsMap.set('2026-12-02', {
        Data: fakeTimestamp(2026, 11, 2),
        Manha: 200,
        Tarde: 100,
        Producao_Total: 300,
        Preco_Venda: 2.6
    });

    const depois = lerDRE();
    assert.equal(depois.leite.dias, 2); // Sem duplicar!
    assert.equal(depois.leite.litros, 550);
    assert.equal(Number(depois.leite.total.toFixed(2)), Number((250 * 2.5 + 300 * 2.6).toFixed(2)));
});

test('Critério 4: Nenhuma data "undefined" nas receitas de ovos integradas e item integrado é somente leitura', () => {
    const ovoComDataPgto = normalizeEggSale('e1', {
        cliente: 'Maria',
        status_pagamento: 'PAGO',
        data_pagamento: '2026-12-18',
        valor_total: 120
    });
    const ovoSoEntrega = normalizeEggSale('e2', {
        cliente: 'Carlos',
        status_pagamento: 'PAGO',
        data_entrega: '2026-12-20',
        valor_total: 90
    });
    const ovoSemData = normalizeEggSale('e3', {
        cliente: 'Ana',
        status_pagamento: 'PAGO',
        valor_total: 60
    });
    const ovoPendente = normalizeEggSale('e4', {
        cliente: 'Pedro',
        status_pagamento: 'PENDENTE',
        data_entrega: '2026-12-22',
        valor_total: 50
    });

    assert.equal(ovoComDataPgto.date, '18/12/2026');
    assert.equal(ovoComDataPgto.data, '18/12/2026');
    assert.equal(ovoComDataPgto.somenteLeitura, true);
    assert.equal(ovoComDataPgto.origemUrl, 'venda_ovos.html');

    assert.equal(ovoSoEntrega.date, '20/12/2026');
    assert.equal(ovoSemData.date, '--/--/----');
    assert.notEqual(ovoSemData.date, 'undefined');
    assert.notEqual(ovoSemData.data, undefined);
    assert.equal(ovoPendente, null);
});

test('Critério 5: Venda de gado exibe aviso explícito enquanto sem valor estruturado e consolida automaticamente quando existir', () => {
    // Sem valor estruturado (situação atual do módulo Rebanho)
    const baixaSemValor = normalizeBaixaGado('VACA-01', {
        status_produtivo: 'VENDIDO',
        data_saida: '2026-12-15',
        obs_saida: 'Vendida para vizinho'
    });
    assert.equal(baixaSemValor.hasValorEstruturado, false);

    const dreSemValor = consolidateFinancialMonth({
        leite: [],
        despesas: [],
        receitasAvulsas: [],
        ovosPagos: [],
        baixasGado: [baixaSemValor],
        year: 2026,
        month: 11,
        statusOrigens: { leite: 'ok', despesas: 'ok', ovos: 'ok', rebanho: 'ok' }
    });
    assert.equal(dreSemValor.gado.consolidado, false);
    assert.match(dreSemValor.gado.aviso, /Venda de gado não consolidada/i);
    assert.ok(dreSemValor.origensNaoConsolidadas.some(o => o.modulo === 'Rebanho'));

    // Com valor estruturado (próxima etapa do módulo Rebanho)
    const baixaComValor = normalizeBaixaGado('VACA-02', {
        status_produtivo: 'VENDIDO',
        data_saida: '2026-12-18',
        valor_venda: 4800
    });
    assert.equal(baixaComValor.hasValorEstruturado, true);
    assert.equal(baixaComValor.valorNum, 4800);

    const dreComValor = consolidateFinancialMonth({
        leite: [],
        despesas: [],
        receitasAvulsas: [],
        ovosPagos: [],
        baixasGado: [baixaComValor],
        year: 2026,
        month: 11,
        statusOrigens: { leite: 'ok', despesas: 'ok', ovos: 'ok', rebanho: 'ok' }
    });
    assert.equal(dreComValor.gado.consolidado, true);
    assert.equal(dreComValor.gado.total, 4800);
    assert.equal(dreComValor.receitaBruta, 4800);
    assert.equal(dreComValor.origensNaoConsolidadas.length, 0);
});

test('Critério 6: Normalizadores suportam formatos legados e nunca mutam os dados originais', () => {
    const rawLeiteLegado = Object.freeze({
        date: '2026-12-05',
        morningLiters: 100,
        afternoonLiters: 50,
        milkPrice: 2.5
    });
    const normLegado = normalizeLeiteRecord('legacy_1', rawLeiteLegado);
    assert.equal(normLegado.litros, 150);
    assert.equal(normLegado.faturamento, 375);

    const rawDesp = Object.freeze({ Data: '10/12/2026', Total: 'R$ 1.234,56' });
    const normDesp = normalizeDespesa('d1', rawDesp);
    assert.equal(normDesp.TotalNum, 1234.56);
    assert.equal(formatDateBR(parseFlexibleDate('2026-12-10')), '10/12/2026');
    assert.equal(parseCurrencyBR('2.50'), 2.5);
    assert.equal(parseCurrencyBR('R$ 2,50'), 2.5);

    const manual = normalizeManualRevenue('m1', Object.freeze({ data: '2026-12-08', valor: 300, categoria: 'Outras Receitas', descricao: 'Queijo' }));
    assert.equal(manual.somenteLeitura, false);
    assert.equal(manual.date, '08/12/2026');
});

test('Validação estrutural: scripts ESM de index.html, despesas.html e financeiro.html têm sintaxe válida e importam finance-utils.js', () => {
    for (const file of ['index.html', 'despesas.html', 'financeiro.html']) {
        const html = fs.readFileSync(path.join(rootDir, file), 'utf8');
        const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
        assert.ok(match, `${file} deve conter <script type="module">`);
        assert.match(match[1], /from\s+["']\.\/finance-utils\.js["']/, `${file} deve importar ./finance-utils.js`);
        const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
        assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`), `Sintaxe inválida em ${file}`);
    }
});

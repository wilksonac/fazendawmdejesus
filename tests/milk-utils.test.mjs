import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    toLocalIsoDate,
    formatDayMonthBR,
    getMonthRangeIso,
    formatMoneyBR,
    formatDecimalBR,
    formatLitersBR,
    normalizePriceHistory,
    upsertPriceRule,
    resolveEffectiveMilkPrice,
    normalizeMilkEntry,
    findDuplicateMilkRecord,
    formatDuplicateConfirmMessage,
    findMissingMilkDays,
    calculateMilkAverages
} from '../milk-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function fakeTimestamp(year, monthIndex, day) {
    return { toDate: () => new Date(year, monthIndex, day, 12, 0, 0) };
}

test('Critério 1: Preço vigente grava R$ 2,50/L sem tocar no campo e respeita vigência retroativa e futura', () => {
    // Cenário real: Firestore ainda tinha defaultMilkPrice = 2.00 e sem milkPriceHistory
    const hoje = resolveEffectiveMilkPrice('2026-12-29', [], 2.00);
    assert.equal(hoje.price, 2.50);
    assert.equal(hoje.effectiveDate, '2026-11-26');

    // Lançamento retroativo anterior a 26/11/2026 usa o preço vigente daquela data (R$ 2,00/L)
    const retroativo = resolveEffectiveMilkPrice('2026-11-20', [], 2.00);
    assert.equal(retroativo.price, 2.00);

    // Nova vigência futura não altera datas passadas
    const historyComFutura = upsertPriceRule([], '2027-01-15', 2.80, 2.00);
    assert.equal(resolveEffectiveMilkPrice('2027-01-20', historyComFutura).price, 2.80);
    assert.equal(resolveEffectiveMilkPrice('2026-12-29', historyComFutura).price, 2.50);
    assert.equal(resolveEffectiveMilkPrice('2026-11-10', historyComFutura).price, 2.00);
});

test('Critério 2: Alerta detecta dias faltantes no mês corrente e limpa ao lançar ou marcar Sem ordenha', () => {
    const faltantesAuditoria = new Set([2, 9, 13, 16, 18, 24, 25]);
    const registros = [];

    for (let dia = 1; dia <= 28; dia++) {
        if (faltantesAuditoria.has(dia)) continue;
        const iso = `2026-12-${String(dia).padStart(2, '0')}`;
        registros.push(normalizeMilkEntry(iso, {
            Data: fakeTimestamp(2026, 11, dia),
            Manha: 180,
            Tarde: 100,
            Producao_Total: 280,
            Preco_Venda: 2.50
        }));
    }

    const refHoje = new Date(2026, 11, 29, 15, 0, 0); // 29/12/2026
    const missing = findMissingMilkDays(registros, 2026, 11, refHoje);
    assert.equal(missing.count, 7);
    assert.deepEqual(missing.missingDates, [
        '2026-12-02', '2026-12-09', '2026-12-13', '2026-12-16',
        '2026-12-18', '2026-12-24', '2026-12-25'
    ]);
    assert.equal(missing.yesterdayMissing, false);

    // Simula apagar ontem (28/12) -> alerta destaca ontem
    const semOntem = registros.filter(r => r.dateIso !== '2026-12-28');
    const missingOntem = findMissingMilkDays(semOntem, 2026, 11, refHoje);
    assert.equal(missingOntem.yesterdayMissing, true);
    assert.equal(missingOntem.yesterdayIso, '2026-12-28');
    assert.equal(missingOntem.count, 8);

    // Lançar 28/12 novamente apaga alerta de ontem
    const aposLancar = [...semOntem, normalizeMilkEntry('2026-12-28', {
        Data: fakeTimestamp(2026, 11, 28),
        Manha: 180,
        Tarde: 100,
        Producao_Total: 280,
        Preco_Venda: 2.50
    })];
    const missingAposLancar = findMissingMilkDays(aposLancar, 2026, 11, refHoje);
    assert.equal(missingAposLancar.yesterdayMissing, false);
    assert.equal(missingAposLancar.count, 7);

    // Marcar 25/12 como "sem ordenha" com motivo limpa o alerta daquele dia sem somar litros
    const aposSemOrdenha = [...aposLancar, normalizeMilkEntry('2026-12-25', {
        Data: fakeTimestamp(2026, 11, 25),
        Manha: 0,
        Tarde: 0,
        Producao_Total: 0,
        Preco_Venda: 2.50,
        semOrdenha: true,
        motivoSemOrdenha: 'Feriado sem coleta'
    })];
    const missingFinal = findMissingMilkDays(aposSemOrdenha, 2026, 11, refHoje);
    assert.equal(missingFinal.count, 6);
    assert.ok(!missingFinal.missingDates.includes('2026-12-25'));
});

test('Critério 3: Aviso de duplicidade identifica data já lançada e mostra manhã/tarde/total', () => {
    const registros = [
        normalizeMilkEntry('2026-12-10', {
            Data: fakeTimestamp(2026, 11, 10),
            Manha: 185.5,
            Tarde: 94.5,
            Producao_Total: 280,
            Preco_Venda: 2.50
        })
    ];

    const dup = findDuplicateMilkRecord(registros, '2026-12-10');
    assert.ok(dup);
    const msg = formatDuplicateConfirmMessage(dup);
    assert.match(msg, /10\/12\/2026/);
    assert.match(msg, /185,5 L/);
    assert.match(msg, /94,5 L/);
    assert.match(msg, /280,0 L/);
    assert.match(msg, /R\$ 2,50\/L/);

    assert.equal(findDuplicateMilkRecord(registros, '2026-12-11'), null);
});

test('Critério 4 e 5: Fechamento de dez/2026 (7.669 L, R$ 19.172,50), duas médias claras e formatos pt-BR', () => {
    const registros = [];
    // 21 dias lançados em 01-28/12 somando 7.669 L a R$ 2,50 (20 * 365 + 369 = 7.669 L)
    const diasLancadosList = [
        1, 3, 4, 5, 6, 7, 8, 10, 11, 12,
        14, 15, 17, 19, 20, 21, 22, 23, 26, 27, 28
    ];
    diasLancadosList.forEach((dia, idx) => {
        const litros = idx === diasLancadosList.length - 1 ? 369 : 365;
        const iso = `2026-12-${String(dia).padStart(2, '0')}`;
        registros.push(normalizeMilkEntry(iso, {
            Data: fakeTimestamp(2026, 11, dia),
            Manha: Math.floor(litros * 0.6),
            Tarde: litros - Math.floor(litros * 0.6),
            Producao_Total: litros,
            Preco_Venda: 2.50
        }));
    });

    const stats = calculateMilkAverages(registros, '2026-12-01', '2026-12-28', new Date(2026, 11, 29));
    assert.equal(stats.totalLitros, 7669);
    assert.equal(Number(stats.totalReceita.toFixed(2)), 19172.50);
    assert.equal(stats.diasLancados, 21);
    assert.equal(stats.diasCalendario, 28);
    assert.equal(formatDecimalBR(stats.mediaDiaLancado, 1), '365,2');
    assert.equal(formatDecimalBR(stats.mediaDiaCalendario, 1), '273,9');

    // Formatos pt-BR obrigatórios
    assert.equal(formatLitersBR(stats.totalLitros, { maxDecimals: 1 }), '7.669 L');
    assert.equal(formatMoneyBR(stats.totalReceita), 'R$ 19.172,50');
    assert.equal(formatMoneyBR(2.5), 'R$ 2,50');
    assert.equal(formatDayMonthBR('2026-12-28'), '28/12');
    assert.deepEqual(getMonthRangeIso(2026, 11), { startIso: '2026-12-01', endIso: '2026-12-31' });
    assert.equal(toLocalIsoDate(new Date(2026, 11, 29, 23, 30, 0)), '2026-12-29');
});

test('Validação estrutural: leite_colaborativo.html e index.html importam milk-utils.js, têm sintaxe válida e controles esperados', () => {
    const leiteHtml = fs.readFileSync(path.join(rootDir, 'leite_colaborativo.html'), 'utf8');
    assert.match(leiteHtml, /id="missingDaysAlert"/);
    assert.match(leiteHtml, /id="btnCancelarEdicao"/);
    assert.match(leiteHtml, /id="filtro-media-lancado"/);
    assert.match(leiteHtml, /id="filtro-media-calendario"/);
    assert.match(leiteHtml, /id="modalPriceConfig"/);

    for (const file of ['leite_colaborativo.html', 'index.html']) {
        const html = fs.readFileSync(path.join(rootDir, file), 'utf8');
        const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
        assert.ok(match, `${file} deve conter <script type="module">`);
        assert.match(match[1], /from\s+["']\.\/milk-utils\.js["']/, `${file} deve importar ./milk-utils.js`);
        const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
        assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`), `Sintaxe inválida em ${file}`);
    }

    // Garante que registro sem campo Mes (ex.: modal rápido antigo) não quebra normalização
    const semMes = normalizeMilkEntry('legacy_quick', {
        Data: fakeTimestamp(2026, 11, 15),
        Manha: 150,
        Tarde: 100,
        Total: 250,
        PrecoLitro: 2.50
    });
    assert.equal(semMes.Mes, 12);
    assert.equal(semMes.Ano, 2026);
    assert.equal(semMes.Total_Venda, 625);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import {
    normalizeDespesa,
    normalizeLeiteRecord,
    normalizeEggSale,
    normalizeManualRevenue,
    normalizeBaixaGado,
    isManualCattleRevenue,
    checkDuplicateCattleRevenue,
    consolidateFinancialMonth,
    formatCurrencyBRL,
    formatPercentBR
} from '../finance-utils.js';
import {
    normalizeAnimalSex,
    formatAnimalSexLabel,
    buildUnifiedHerdSanitation
} from '../herd-utils.js';
import {
    AFTERNOON_MILKING_CUTOFF_HOUR,
    findMissingMilkDays,
    normalizeMilkEntry
} from '../milk-utils.js';
import {
    findSuggestedDuplicateCustomerPairs,
    buildConsolidatedCustomers
} from '../eggs-utils.js';
import {
    buildUnifiedInbox,
    buildArchiveEntry
} from '../inbox-closing-utils.js';
import { APP_VERSION, formatRoleLabel, ROLES } from '../core-platform.js';

test('M9.1: Venda de gado manual em dez/2026 remove alerta de não consolidada, mantém DRE exato e trava duplicidade', () => {
    const leite = [
        normalizeLeiteRecord('2026-12-29', { Data: '2026-12-29', Producao_Total: 7950, Preco_Venda: 2.5 })
    ];
    const ovos = [
        normalizeEggSale('ov1', { status_pagamento: 'PAGO', data_pagamento: '2026-12-20', valor_total: 2940, cliente: 'Lote' })
    ];
    const avulsas = [
        normalizeManualRevenue('rev1', {
            date: '2026-12-15',
            category: 'Outras Receitas',
            amount: 26530,
            description: 'Venda de 12 bezerros',
            paymentMethod: 'Pix',
            notes: 'Pago via Pix na entrega'
        })
    ];
    const baixasSemValor = Array.from({ length: 8 }, (_, i) =>
        normalizeBaixaGado(`b${i}`, { status_produtivo: 'VENDIDO', data_saida: '2026-12-15' })
    );
    const despesas = [
        normalizeDespesa('d1', { Data: '2026-12-10', Total: 7673.74, Categoria: 'Estrutura' }),
        normalizeDespesa('d2', { Data: '2026-12-30', Total: 13791.95, Categoria: 'Leite / Gado' }),
        normalizeDespesa('d3', { Data: '2026-12-30', Total: 165.00, Categoria: 'Leite / Gado' }),
        normalizeDespesa('d4', { Data: '2026-12-30', Total: 300.00, Categoria: 'Casa / Pessoal' })
    ];

    const dre = consolidateFinancialMonth({
        leite,
        despesas,
        receitasAvulsas: avulsas,
        ovosPagos: ovos,
        baixasGado: baixasSemValor,
        year: 2026,
        month: 11
    });

    assert.equal(isManualCattleRevenue(avulsas[0]), true);
    assert.equal(dre.receitaBruta, 49345);
    assert.equal(Number(dre.totalDespesas.toFixed(2)), 21930.69);
    assert.equal(Number(dre.resultadoLiquido.toFixed(2)), 27414.31);
    assert.equal(dre.gado.consolidado, true);
    assert.equal(dre.gado.aviso, null);
    assert.match(dre.gado.manualInfo, /Venda de gado lançada manualmente: R\$ 26\.530,00 em 15\/12/);
    assert.equal(dre.origensNaoConsolidadas.length, 0);
    assert.equal(avulsas[0].paymentMethod, 'Pix');
    assert.equal(avulsas[0].notes, 'Pago via Pix na entrega');

    const dup = checkDuplicateCattleRevenue(avulsas, '2026-12-28', 'Venda de gado', 'Mais 2 garrotes');
    assert.equal(dup.isDuplicate, true);
    assert.equal(dup.existing.length, 1);
});

test('M9.2: Saneamento do Rebanho e Caixa de Pendências compartilham fonte única e arquivamento', () => {
    const ativos = [
        { id: '181', status_produtivo: 'LACTAÇÃO', data_evento: '2025-06-04', tipo: '' },
        { id: '100', status_produtivo: 'LACTAÇÃO', data_evento: '', tipo: 'FEMEA' },
        { id: '101', status_produtivo: 'LACTAÇÃO', data_evento: '2024-01-01', tipo: 'FEMEA' }
    ];
    const baixados = [
        { id: '402', status_produtivo: 'VENDIDO', data_saida: '' },
        { id: 'F071', status_produtivo: 'MORTO', data_saida: '' }
    ];

    const archEntry = buildArchiveEntry({
        key: 'SAN_DATA_ND',
        titulo: '1 vaca sem data de referência (N/D)',
        modulo: 'Rebanho',
        isGroup: true,
        motivo: 'Histórico sem data confiável',
        user: { displayName: 'Wilkson' },
        now: new Date('2026-12-30T12:00:00')
    });
    const archivedMap = { SAN_DATA_ND: archEntry };

    const sanRebanho = buildUnifiedHerdSanitation({
        ativos,
        baixados,
        archivedMap,
        cutoffDateIso: '2026-12-01',
        referenceDate: new Date('2026-12-30T12:00:00')
    });

    const caixa = buildUnifiedInbox({
        animaisAtivos: ativos,
        animaisBaixados: baixados,
        archivedMap,
        cutoffDateIso: '2026-12-01',
        year: 2026,
        month: 11,
        referenceDate: new Date('2026-12-30T12:00:00')
    });

    const rebanhoIds = sanRebanho.activeGroups.map(g => `${g.id}:${g.count}`).sort();
    const caixaRebanhoIds = caixa.sanitationGroups.filter(g => g.modulo === 'Rebanho').map(g => `${g.id}:${g.count}`).sort();
    assert.deepEqual(rebanhoIds, caixaRebanhoIds);
    assert.ok(!rebanhoIds.some(x => x.startsWith('SAN_DATA_ND')));
    assert.ok(rebanhoIds.includes('SAN_BAIXA_SEM_DATA:2'));
    assert.ok(rebanhoIds.includes('SAN_VENDA_SEM_VALOR:1'));
    assert.ok(rebanhoIds.includes('SAN_SEXO_ANTIGO:1'));
});

test('M9.3: Alerta de leite faltante dispara para hoje após as 19h e some ao lançar', () => {
    assert.equal(AFTERNOON_MILKING_CUTOFF_HOUR, 19);
    const recs = [];
    for (let d = 1; d <= 29; d++) {
        const iso = `2026-12-${String(d).padStart(2, '0')}`;
        recs.push(normalizeMilkEntry(iso, { Data: iso, Producao_Total: 270, Preco_Venda: 2.5 }));
    }

    const before19 = findMissingMilkDays(recs, 2026, 11, new Date(2026, 11, 30, 15, 30, 0));
    assert.equal(before19.todayMissing, false);
    assert.equal(before19.count, 0);

    const after19 = findMissingMilkDays(recs, 2026, 11, new Date(2026, 11, 30, 19, 15, 0));
    assert.equal(after19.todayMissing, true);
    assert.deepEqual(after19.missingDates, ['2026-12-30']);

    recs.push(normalizeMilkEntry('2026-12-30', { Data: '2026-12-30', Producao_Total: 280, Preco_Venda: 2.5 }));
    const afterLaunch = findMissingMilkDays(recs, 2026, 11, new Date(2026, 11, 30, 20, 0, 0));
    assert.equal(afterLaunch.todayMissing, false);
    assert.equal(afterLaunch.count, 0);
});

test('M9.5: Sexo vazio do 181 nunca presume Fêmea e sugestões de duplicados detectam os 5 pares reais', () => {
    assert.equal(normalizeAnimalSex(''), 'A CONFIRMAR');
    assert.equal(normalizeAnimalSex(null), 'A CONFIRMAR');
    assert.equal(formatAnimalSexLabel(''), 'A confirmar');
    assert.equal(formatAnimalSexLabel('MACHO'), 'Macho');
    assert.equal(formatAnimalSexLabel('FEMEA'), 'Fêmea');

    const clientes = buildConsolidatedCustomers([], [
        { id: 'c1', nome: 'Eliene Maria clara', whatsapp: '' },
        { id: 'c2', nome: 'Eliene', whatsapp: '' },
        { id: 'c3', nome: 'Guatavo', whatsapp: '' },
        { id: 'c4', nome: 'Gustavo', whatsapp: '' },
        { id: 'c5', nome: 'Oswaldo', whatsapp: '' },
        { id: 'c6', nome: 'Osvaldo', whatsapp: '' },
        { id: 'c7', nome: 'Wilame', whatsapp: '' },
        { id: 'c8', nome: 'Willamy', whatsapp: '' },
        { id: 'c9', nome: 'Nieldo', whatsapp: '' },
        { id: 'c10', nome: 'Nieldo Vale', whatsapp: '' }
    ]);

    const pairs = findSuggestedDuplicateCustomerPairs(clientes);
    const titles = pairs.map(p => p.titulo);
    assert.ok(titles.some(t => t.includes('Eliene') && t.includes('Eliene Maria clara')));
    assert.ok(titles.some(t => t.includes('Guatavo') && t.includes('Gustavo')));
    assert.ok(titles.some(t => t.includes('Oswaldo') && t.includes('Osvaldo')));
    assert.ok(titles.some(t => t.includes('Wilame') && t.includes('Willamy')));
    assert.ok(titles.some(t => t.includes('Nieldo') && t.includes('Nieldo Vale')));
});

test('M9.7: Formatos pt-BR, versão de build, perfil de acesso e sintaxe ESM de todos os HTMLs', () => {
    assert.equal(formatPercentBR(84.4, 1), '84,4%');
    assert.equal(formatCurrencyBRL(1234.56), 'R$ 1.234,56');
    assert.ok(APP_VERSION.startsWith('v2026.12.30'));
    assert.equal(formatRoleLabel(ROLES.DONO), 'Dono / Sócio');

    const htmlFiles = [
        'index.html',
        'financeiro.html',
        'despesas.html',
        'leite_colaborativo.html',
        'registro_animais.html',
        'venda_ovos.html',
        'checklist.html',
        'pendencias.html'
    ];

    for (const file of htmlFiles) {
        const html = fs.readFileSync(file, 'utf8');
        const matches = [...html.matchAll(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/g)];
        assert.ok(matches.length > 0, `${file} deve conter script module`);
        for (const m of matches) {
            const stripped = m[1].replace(/^\s*import\s[\s\S]*?from\s+["'][^"']+["'];?/gm, '');
            assert.doesNotThrow(() => new vm.Script(stripped, { filename: file }), `Erro de sintaxe em ${file}`);
        }
    }
});

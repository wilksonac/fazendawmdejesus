import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeDespesa } from '../finance-utils.js';
import {
    COST_CENTER_CATEGORIES,
    CLOSED_COST_CENTERS,
    mapLegacyCategory,
    isBankTestSample,
    filterValidBankPending,
    validateRateio,
    enrichExpense,
    aggregateByCostCenter,
    findDuplicateExpense,
    validateExpenseBeforeSave
} from '../expenses-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Critério 1: Amostra de teste do Banco (out-nov/2025, 13 pendências) é ignorada e não gera pendência', () => {
    const amostra13 = [
        ...Array.from({ length: 7 }, (_, i) => ({
            docId: `out_${i}`,
            Data: `${String(i + 5).padStart(2, '0')}/10/2025`,
            Detalhes: 'Teste extrato outubro',
            Valor: '-28.000,00',
            conciliado: false
        })),
        ...Array.from({ length: 6 }, (_, i) => ({
            docId: `nov_${i}`,
            Data: `${String(i + 3).padStart(2, '0')}/11/2025`,
            Detalhes: 'Teste extrato novembro',
            Valor: '-28.211,00',
            conciliado: false
        }))
    ];

    amostra13.forEach(item => assert.equal(isBankTestSample(item), true));
    assert.equal(filterValidBankPending(amostra13).length, 0);

    // Transação real em dez/2026 continua aparecendo normalmente se existir
    const real2026 = { docId: 'real_1', Data: '15/12/2026', Detalhes: 'PIX Fornecedor', Valor: '-500,00', conciliado: false };
    assert.equal(isBankTestSample(real2026), false);
    assert.equal(filterValidBankPending([...amostra13, real2026]).length, 1);
});

test('Critério 2: Barra de período compartilhada e estado único (Resumo <-> Extrato) presentes em despesas.html', () => {
    const html = fs.readFileSync(path.join(rootDir, 'despesas.html'), 'utf8');
    const idxBarra = html.indexOf('id="barra-periodo-compartilhada"');
    const idxResumo = html.indexOf('id="tela-resumo"');
    const idxExtrato = html.indexOf('id="tela-despesas"');

    assert.ok(idxBarra > 0 && idxBarra < idxResumo && idxResumo < idxExtrato,
        'Barra de período compartilhada deve ficar acima de Resumo e Extrato');
    assert.match(html, /window\.estadoFiltro\s*=/);
    assert.match(html, /id="lbl-periodo-ativo"/);
    assert.match(html, /id="kpi-a-pagar-valor"/);
    assert.doesNotMatch(html, /kpi-pendentes-extrato/);
});

test('Critério 3: Despesa preserva foto, vencimento, status (PAGO / A PAGAR / vencida) e autor automático', () => {
    const raw = normalizeDespesa('d_nova', {
        Data: '20/12/2026',
        Categoria: 'Granja',
        'Sub Categoria': 'Mão de Obra',
        Descrição: 'Diária manejo granja',
        Total: 'R$ 250,00',
        StatusPagamento: 'A PAGAR',
        Vencimento: '2026-12-25',
        Autor: 'Wilkson',
        ComprovanteUrl: 'data:image/jpeg;base64,abc123'
    });

    const enriched = enrichExpense(raw);
    assert.equal(enriched.StatusPagamento, 'A PAGAR');
    assert.equal(enriched.VencimentoBr, '25/12/2026');
    assert.equal(enriched.isVencida, true);
    assert.equal(enriched.Autor, 'Wilkson');
    assert.equal(enriched.ComprovanteUrl, 'data:image/jpeg;base64,abc123');
    assert.equal(enriched.Categoria, 'Granja');
    assert.equal(enriched['Sub Categoria'], 'Mão de Obra');
});

test('Critério 4: Lista fechada de categorias + migração reversível sem alterar totais históricos + justificativa em Outros', () => {
    assert.deepEqual(CLOSED_COST_CENTERS, ['Leite / Gado', 'Granja', 'Estrutura', 'Casa / Pessoal']);
    assert.ok(COST_CENTER_CATEGORIES['Granja'].includes('Mão de Obra'));
    assert.ok(COST_CENTER_CATEGORIES['Estrutura'].includes('Estrutura Galpão'));

    const antigas = [
        normalizeDespesa('1', { Data: '05/12/2026', Categoria: 'Pecuária', 'Sub Categoria': 'Sal Mineral', Descrição: 'Sal mineral 25kg', Total: 'R$ 420,00' }),
        normalizeDespesa('2', { Data: '06/12/2026', Categoria: 'Infraestrutura', 'Sub Categoria': 'Estrutura Galpão', Descrição: 'Telhas galpão', Total: 'R$ 1.850,50' }),
        normalizeDespesa('3', { Data: '07/12/2026', Categoria: 'Administrativo', 'Sub Categoria': 'Energia Elétrica', Descrição: 'Conta de luz', Total: 'R$ 612,24' }),
        normalizeDespesa('4', { Data: '08/12/2026', Categoria: 'Gado / Rebanho', 'Sub Categoria': 'Vacinas', Descrição: 'Vacina aftosa', Total: 'R$ 340,00' }),
        normalizeDespesa('5', { Data: '09/12/2026', Categoria: 'Granja', 'Sub Categoria': 'Mão de Obra', Descrição: 'Diária', Total: 'R$ 300,00' })
    ];

    const somaAntes = antigas.reduce((s, d) => s + d.TotalNum, 0);
    const migradas = antigas.map(enrichExpense);
    const somaDepois = migradas.reduce((s, d) => s + d.TotalNum, 0);

    assert.equal(Number(somaAntes.toFixed(2)), Number(somaDepois.toFixed(2)));
    assert.equal(migradas[0].Categoria, 'Leite / Gado');
    assert.equal(migradas[0]['Sub Categoria'], 'Sal Mineral');
    assert.equal(migradas[0].CategoriaOriginal, 'Pecuária');
    assert.equal(migradas[1].Categoria, 'Estrutura');
    assert.equal(migradas[1]['Sub Categoria'], 'Estrutura Galpão');
    assert.equal(migradas[2].Categoria, 'Estrutura');
    assert.equal(migradas[2]['Sub Categoria'], 'Energia Elétrica');
    assert.equal(migradas[3].Categoria, 'Leite / Gado');

    // "Outros" exige justificativa
    const semJust = validateExpenseBeforeSave({
        dateIso: '2026-12-20',
        total: 100,
        categoria: 'Estrutura',
        subCategoria: 'Outros',
        descricao: 'Compra diversa',
        justificativaOutros: '',
        observacoes: ''
    });
    assert.equal(semJust.valid, false);
    assert.ok(semJust.errors.some(e => /Outros/i.test(e)));

    const comJust = validateExpenseBeforeSave({
        dateIso: '2026-12-20',
        total: 100,
        categoria: 'Estrutura',
        subCategoria: 'Outros',
        descricao: 'Compra diversa',
        justificativaOutros: 'Taxa cartório escritura'
    });
    assert.equal(comJust.valid, true);
});

test('Critério 5: Rateio simples entre 2 centros (soma = 100%) e distribuição exata sem mudar total', () => {
    const invalidoSoma = validateRateio(true, 'Leite / Gado', 60, 'Granja', 30, 1000);
    assert.equal(invalidoSoma.valid, false);

    const invalidoMesmoCentro = validateRateio(true, 'Granja', 50, 'Granja', 50, 1000);
    assert.equal(invalidoMesmoCentro.valid, false);

    const valido = validateRateio(true, 'Leite / Gado', 60, 'Granja', 40, 1000.01);
    assert.equal(valido.valid, true);
    assert.equal(Number((valido.rateio[0].valor + valido.rateio[1].valor).toFixed(2)), 1000.01);

    const despRateada = enrichExpense(normalizeDespesa('r1', {
        Data: '15/12/2026',
        Categoria: 'Leite / Gado',
        'Sub Categoria': 'Energia / Água',
        Descrição: 'Energia bomba + granja',
        Total: 'R$ 1.000,01',
        Rateio: valido.rateio
    }));

    const porCentro = aggregateByCostCenter([despRateada]);
    assert.equal(porCentro['Leite / Gado'], 600.01);
    assert.equal(porCentro['Granja'], 400);
    assert.equal(Number((porCentro['Leite / Gado'] + porCentro['Granja']).toFixed(2)), 1000.01);
});

test('Critério 6: Duplicidade aparente, valor R$ 0,00 e data fora do intervalo (< 2024) geram aviso antes de gravar', () => {
    const existentes = [
        enrichExpense(normalizeDespesa('dup1', {
            Data: '12/12/2026',
            Categoria: 'Estrutura',
            'Sub Categoria': 'Manutenção Predial',
            Descrição: 'Kit reparo registro',
            Total: 'R$ 70,12'
        }))
    ];

    const checkDup = validateExpenseBeforeSave({
        dateIso: '2026-12-12',
        total: 70.12,
        categoria: 'Estrutura',
        subCategoria: 'Manutenção Predial',
        descricao: 'Kit reparo registro 3/4',
        existingDespesas: existentes
    });
    assert.equal(checkDup.valid, true);
    assert.ok(checkDup.duplicate);
    assert.ok(checkDup.warnings.some(w => /duplicidade/i.test(w)));

    const checkZeroEData = validateExpenseBeforeSave({
        dateIso: '2015-05-10',
        total: 0,
        categoria: 'Estrutura',
        subCategoria: 'Cercas / Pastagens',
        descricao: 'Arame farpado',
        existingDespesas: existentes
    });
    assert.equal(checkZeroEData.valid, true);
    assert.ok(checkZeroEData.warnings.some(w => /0,00/.test(w)));
    assert.ok(checkZeroEData.warnings.some(w => /intervalo plausível/i.test(w)));
});

test('Validação estrutural: despesas.html importa expenses-utils.js e tem sintaxe ESM válida', () => {
    const html = fs.readFileSync(path.join(rootDir, 'despesas.html'), 'utf8');
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match);
    assert.match(match[1], /from\s+["']\.\/expenses-utils\.js["']/);
    const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
    assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`));
});

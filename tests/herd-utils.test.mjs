import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeBaixaGado, consolidateFinancialMonth } from '../finance-utils.js';
import {
    calculateCattleSaleValue,
    suggestCalfId,
    shouldMotherEnterLactation,
    validateStatusTransition,
    evaluateLactationAlerts,
    buildHerdSanitationList
} from '../herd-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('Critério 1: Calculadora de venda (peso ÷ 30 × arroba) calcula valor exato e alimenta a Gestão Financeira (Módulo 1)', () => {
    // Exemplo real da auditoria: 1.371 kg bruto ÷ 30 = 45,7 @ × R$ 350,00 = R$ 15.995,00
    const calcLote = calculateCattleSaleValue(1371, 350);
    assert.equal(calcLote.arrobasLiquidas, 45.7);
    assert.equal(calcLote.valorTotal, 15995);

    const calcUnit = calculateCattleSaleValue(420, 350);
    assert.equal(calcUnit.arrobasLiquidas, 14);
    assert.equal(calcUnit.valorTotal, 4900);

    // Integração direta com finance-utils (Módulo 1)
    const baixa = normalizeBaixaGado('VACA-99', {
        id: 'VACA-99',
        status_produtivo: 'VENDIDO',
        data_saida: '2026-12-15',
        peso_bruto_kg: 420,
        arrobas_liquidas: calcUnit.arrobasLiquidas,
        preco_arroba: 350,
        valor_venda: calcUnit.valorTotal,
        comprador: 'Frigorífico Regional',
        status_recebimento: 'PAGO'
    });

    assert.equal(baixa.hasValorEstruturado, true);
    assert.equal(baixa.valorNum, 4900);
    assert.equal(baixa.comprador, 'Frigorífico Regional');

    const dre = consolidateFinancialMonth({
        leite: [],
        despesas: [],
        receitasAvulsas: [],
        ovosPagos: [],
        baixasGado: [baixa],
        year: 2026,
        month: 11,
        statusOrigens: { leite: 'ok', despesas: 'ok', ovos: 'ok', rebanho: 'ok' }
    });
    assert.equal(dre.gado.consolidado, true);
    assert.equal(dre.gado.total, 4900);
    assert.equal(dre.receitaBruta, 4900);
});

test('Critério 2: Nascimento sugere F+mãe, aceita sexo A CONFIRMAR como pendência e protege mãe em parto retroativo', () => {
    assert.equal(suggestCalfId('097'), 'F097');
    assert.equal(suggestCalfId('VACA-12'), 'F12');
    assert.equal(suggestCalfId('F097'), 'F097');

    const refHoje = new Date(2026, 11, 29, 12, 0, 0);

    // Nascimento recente (10 dias atrás) -> mãe entra automaticamente em lactação
    const recente = shouldMotherEnterLactation('2026-12-19', refHoje);
    assert.equal(recente.autoLactation, true);
    assert.equal(recente.isRetroactive, false);

    // Nascimento retroativo (120 dias atrás) -> NÃO altera mãe automaticamente
    const retroativo = shouldMotherEnterLactation('2026-08-31', refHoje);
    assert.equal(retroativo.autoLactation, false);
    assert.equal(retroativo.isRetroactive, true);

    // Bezerro com sexo "A CONFIRMAR" vira pendência visível no saneamento
    const pendencias = buildHerdSanitationList([
        { id: 'F097', tipo: 'A CONFIRMAR', status_produtivo: 'ATIVO', nascimento: '2026-12-28' }
    ], [], refHoje);
    assert.equal(pendencias.length, 1);
    assert.equal(pendencias[0].type, 'SEXO_PENDENTE');
});

test('Critério 3: Tela de Saneamento lista N/D, >450 dias, sem sexo e baixas sem data/valor, e editar remove o item', () => {
    const refHoje = new Date(2026, 11, 29, 12, 0, 0);

    const ativos = [
        { id: 'V01', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO' }, // DATA_ND
        { id: 'V02', tipo: 'FEMEA', status_produtivo: 'LACTAÇÃO', data_evento: '2023-10-10' }, // > 450 dias (1176d)
        { id: 'V03', tipo: 'FEMEA', status_produtivo: 'SECA', data_evento: '2025-01-18' }, // > 450 dias (710d)
        { id: 'B04', tipo: '', status_produtivo: 'ATIVO' } // SEXO_PENDENTE
    ];

    const baixados = [
        { id: '402', status_produtivo: 'VENDIDO' }, // BAIXA_SEM_DATA + VENDA_SEM_VALOR
        { id: 'F071', status_produtivo: 'MORTO' } // BAIXA_SEM_DATA
    ];

    const antes = buildHerdSanitationList(ativos, baixados, refHoje);
    const tipos = antes.map(i => i.type);
    assert.ok(tipos.includes('DATA_ND'));
    assert.ok(tipos.includes('STAGE_OVER_450'));
    assert.ok(tipos.includes('SEXO_PENDENTE'));
    assert.ok(tipos.includes('BAIXA_SEM_DATA'));
    assert.ok(tipos.includes('VENDA_SEM_VALOR'));

    // Corrigir V01 marcando como "data desconhecida" remove da lista e exclui de alertas fictícios
    const ativosCorrigidos = ativos.map(a => a.id === 'V01' ? { ...a, data_desconhecida: true } : a);
    const depois = buildHerdSanitationList(ativosCorrigidos, baixados, refHoje);
    assert.ok(!depois.some(i => i.id === 'V01'));

    // Data desconhecida fica fora dos alertas de secagem e é contabilizada no aviso
    const evalAlertas = evaluateLactationAlerts(ativosCorrigidos, refHoje);
    assert.equal(evalAlertas.ignoradosSemData, 1);
    assert.equal(evalAlertas.alertasSecagem.length, 0); // V02 (>450d) é implausível, não gera alerta fictício
});

test('Critério 4: Transição de status coerente e validação estrutural/sintaxe ESM de registro_animais.html', () => {
    const incoerente = validateStatusTransition('LACTAÇÃO', 'SECA', '2026-12-20', '2026-12-10');
    assert.ok(incoerente.warnings.length > 0);

    const coerente = validateStatusTransition('LACTAÇÃO', 'SECA', '2026-03-01', '2026-12-20');
    assert.equal(coerente.valid, true);
    assert.equal(coerente.warnings.length, 0);

    const html = fs.readFileSync(path.join(rootDir, 'registro_animais.html'), 'utf8');
    assert.match(html, /id="tab-nav-saneamento"/);
    assert.match(html, /id="tela-saneamento"/);
    assert.match(html, /id="box-venda-estruturada"/);
    assert.match(html, /id="lista-maes-rebanho"/);
    assert.match(html, /value="A CONFIRMAR"/);

    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match);
    assert.match(match[1], /from\s+["']\.\/herd-utils\.js["']/);
    const stripped = match[1].replace(/import[\s\S]*?from\s+["'][^"']+["'];?/g, '');
    assert.doesNotThrow(() => new Function(`return async () => { ${stripped} }`));
});

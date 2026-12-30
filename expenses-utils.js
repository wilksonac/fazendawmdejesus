/**
 * Módulo de regras puras de Despesas — Cockpit Agro (Fazenda WM de Jesus)
 * Governança de categorias (reversível), filtro da amostra do Banco, rateio,
 * validações de duplicidade/valor zero/data implausível e status/vencimento.
 */

import {
    parseFlexibleDate,
    parseCurrencyBR,
    formatDateBR,
    formatCurrencyBRL
} from './finance-utils.js';

export const COST_CENTER_CATEGORIES = {
    'Leite / Gado': [
        'Ração / Silagem',
        'Sal Mineral',
        'Medicamentos / Vacinas',
        'Reprodução / IATF',
        'Brincos / Identificação',
        'Aquisição de Animais',
        'Frete Boiadeiro',
        'Mão de Obra',
        'Energia / Água',
        'Manutenção / Equipamentos',
        'Outros'
    ],
    'Granja': [
        'Ração',
        'Medicamentos / Vacinas',
        'Embalagens',
        'Mão de Obra',
        'Energia / Água',
        'Manutenção / Equipamentos',
        'Aquisição de Aves',
        'Outros'
    ],
    'Estrutura': [
        'Estrutura Galpão',
        'Cercas / Pastagens',
        'Manutenção Predial',
        'Veículos / Trator',
        'Combustível',
        'Ferramentas / Equipamentos',
        'Energia Elétrica',
        'Internet / Telefonia',
        'Impostos / ITR',
        'Serviços / Diárias',
        'Outros'
    ],
    'Casa / Pessoal': [
        'Mercado / Alimentação',
        'Energia / Água Casa',
        'Manutenção Casa',
        'Saúde / Farmácia',
        'Pessoal / Retiradas',
        'Outros'
    ]
};

export const CLOSED_COST_CENTERS = Object.keys(COST_CENTER_CATEGORIES);
export const MIN_PLAUSIBLE_YEAR = 2024;

function normalizeText(str) {
    return str
        ? String(str).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
        : '';
}

function toIsoDate(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Mapeia categorias antigas para a nova lista fechada de centros de custo
 * de forma 100% reversível na leitura (preservando os valores originais).
 */
export function mapLegacyCategory(rawCat = '', rawSub = '', rawDesc = '') {
    const catOrig = String(rawCat || '').trim();
    const subOrig = String(rawSub || '').trim();
    const catNorm = normalizeText(catOrig);
    const subNorm = normalizeText(subOrig);
    const descNorm = normalizeText(rawDesc);
    const combined = `${catNorm} ${subNorm} ${descNorm}`;

    // Já está na governança fechada
    if (CLOSED_COST_CENTERS.includes(catOrig)) {
        let subMapped = subOrig || 'Outros';
        if (catOrig === 'Estrutura' && subNorm.includes('galp')) {
            subMapped = 'Estrutura Galpão';
        }
        return {
            categoria: catOrig,
            subCategoria: subMapped,
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: false
        };
    }

    // Regras específicas de auditoria (itens que apareciam espalhados)
    if (combined.includes('estrutura galp') || combined.includes('galpao')) {
        return {
            categoria: 'Estrutura',
            subCategoria: 'Estrutura Galpão',
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    if (subNorm.includes('sal mineral') || descNorm.includes('sal mineral')) {
        return {
            categoria: 'Leite / Gado',
            subCategoria: 'Sal Mineral',
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    if (subNorm.includes('energia') || descNorm.includes('energia eletrica') || descNorm.includes('cemig') || descNorm.includes('enel')) {
        if (catNorm.includes('granja')) {
            return {
                categoria: 'Granja',
                subCategoria: 'Energia / Água',
                categoriaOriginal: catOrig,
                subCategoriaOriginal: subOrig,
                migrada: true
            };
        }
        if (catNorm.includes('casa') || catNorm.includes('pessoal')) {
            return {
                categoria: 'Casa / Pessoal',
                subCategoria: 'Energia / Água Casa',
                categoriaOriginal: catOrig,
                subCategoriaOriginal: subOrig,
                migrada: true
            };
        }
        return {
            categoria: 'Estrutura',
            subCategoria: 'Energia Elétrica',
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    // Mapeamento de categorias legadas -> 4 centros fechados
    if (catNorm.includes('gado') || catNorm.includes('rebanho') || catNorm.includes('pecuaria') || catNorm.includes('leite')) {
        let sub = 'Outros';
        if (subNorm.includes('racao') || subNorm.includes('silagem') || subNorm.includes('alimenta')) sub = 'Ração / Silagem';
        else if (subNorm.includes('sal')) sub = 'Sal Mineral';
        else if (subNorm.includes('medic') || subNorm.includes('vacin') || subNorm.includes('sanid')) sub = 'Medicamentos / Vacinas';
        else if (subNorm.includes('reprod') || subNorm.includes('iatf')) sub = 'Reprodução / IATF';
        else if (subNorm.includes('brinco')) sub = 'Brincos / Identificação';
        else if (subNorm.includes('aquisic')) sub = 'Aquisição de Animais';
        else if (subNorm.includes('frete')) sub = 'Frete Boiadeiro';
        else if (subNorm.includes('mao de obra') || subNorm.includes('diaria') || subNorm.includes('salario')) sub = 'Mão de Obra';
        return {
            categoria: 'Leite / Gado',
            subCategoria: sub,
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    if (catNorm.includes('granja') || catNorm.includes('ovos')) {
        let sub = 'Outros';
        if (subNorm.includes('racao')) sub = 'Ração';
        else if (subNorm.includes('medic') || subNorm.includes('vacin')) sub = 'Medicamentos / Vacinas';
        else if (subNorm.includes('embalag')) sub = 'Embalagens';
        else if (subNorm.includes('mao de obra') || subNorm.includes('diaria')) sub = 'Mão de Obra';
        else if (subNorm.includes('manut') || subNorm.includes('equip')) sub = 'Manutenção / Equipamentos';
        return {
            categoria: 'Granja',
            subCategoria: sub,
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    if (catNorm.includes('casa') || catNorm.includes('pessoal')) {
        return {
            categoria: 'Casa / Pessoal',
            subCategoria: subOrig || 'Outros',
            categoriaOriginal: catOrig,
            subCategoriaOriginal: subOrig,
            migrada: true
        };
    }

    // Infraestrutura, Administrativo, Agricultura, Outros -> Estrutura
    let sub = 'Outros';
    if (subNorm.includes('predial')) sub = 'Manutenção Predial';
    else if (subNorm.includes('veicul') || subNorm.includes('trator')) sub = 'Veículos / Trator';
    else if (subNorm.includes('combust')) sub = 'Combustível';
    else if (subNorm.includes('ferrament') || subNorm.includes('equip')) sub = 'Ferramentas / Equipamentos';
    else if (subNorm.includes('cerca') || subNorm.includes('pasto') || subNorm.includes('semente') || subNorm.includes('fertiliz') || subNorm.includes('herbic') || subNorm.includes('insumo')) sub = 'Cercas / Pastagens';
    else if (subNorm.includes('imposto') || subNorm.includes('itr')) sub = 'Impostos / ITR';
    else if (subNorm.includes('internet') || subNorm.includes('telefon')) sub = 'Internet / Telefonia';
    else if (subNorm.includes('salario') || subNorm.includes('diaria') || subNorm.includes('mao de obra') || subNorm.includes('servic')) sub = 'Serviços / Diárias';

    return {
        categoria: 'Estrutura',
        subCategoria: sub,
        categoriaOriginal: catOrig,
        subCategoriaOriginal: subOrig,
        migrada: true
    };
}

/**
 * Identifica a amostra de teste de out-nov/2025 no extrato bancário (13 pendências / R$ 365.266,00).
 * Deve ser ignorada: não alertar, não categorizar e não incluir em nenhum total.
 */
export function isBankTestSample(item = {}) {
    if (!item) return false;
    if (item.amostraTeste === true || item.ignorar === true) return true;

    const dt = parseFlexibleDate(item.Data || item.data || item.date);
    if (!dt) return false;
    const y = dt.getFullYear();
    const m = dt.getMonth(); // 9 = out, 10 = nov
    return y === 2025 && (m === 9 || m === 10);
}

export function filterValidBankPending(extratos = []) {
    return (extratos || []).filter(item => !item.conciliado && !isBankTestSample(item));
}

/**
 * Valida e calcula o rateio simples entre 2 centros de custo (percentuais somam 100%).
 */
export function validateRateio(enabled, centro1, pct1Raw, centro2, pct2Raw, totalRaw) {
    if (!enabled) {
        return { valid: true, error: null, rateio: null };
    }

    const p1 = Number(pct1Raw);
    const p2 = Number(pct2Raw);
    const total = parseCurrencyBR(totalRaw);

    if (!centro1 || !centro2) {
        return { valid: false, error: 'Selecione os dois centros de custo para o rateio.', rateio: null };
    }
    if (centro1 === centro2) {
        return { valid: false, error: 'O segundo centro de custo do rateio deve ser diferente do principal.', rateio: null };
    }
    if (!Number.isFinite(p1) || !Number.isFinite(p2) || p1 <= 0 || p2 <= 0) {
        return { valid: false, error: 'Os percentuais do rateio devem ser maiores que zero.', rateio: null };
    }
    if (Math.abs((p1 + p2) - 100) > 0.01) {
        return { valid: false, error: `Os percentuais do rateio devem somar 100% (atual: ${(p1 + p2).toFixed(1)}%).`, rateio: null };
    }

    const val1 = Math.round(total * (p1 / 100) * 100) / 100;
    const val2 = Math.round((total - val1) * 100) / 100;

    return {
        valid: true,
        error: null,
        rateio: [
            { centro: centro1, percentual: p1, valor: val1 },
            { centro: centro2, percentual: p2, valor: val2 }
        ]
    };
}

/**
 * Enriquece uma despesa já normalizada com governança de categorias (reversível),
 * status de pagamento, vencimento, autor e rateio.
 */
export function enrichExpense(despesa) {
    const mapped = mapLegacyCategory(
        despesa.Categoria,
        despesa['Sub Categoria'],
        despesa.Descrição
    );

    const statusRaw = String(despesa.StatusPagamento || despesa.status_pagamento || 'PAGO').toUpperCase().trim();
    const statusPagamento = statusRaw === 'A PAGAR' ? 'A PAGAR' : 'PAGO';
    const vencimentoObj = parseFlexibleDate(despesa.Vencimento || despesa.vencimento);
    const vencimentoIso = vencimentoObj ? toIsoDate(vencimentoObj) : '';
    const vencimentoBr = vencimentoObj ? formatDateBR(vencimentoObj) : '';

    const hoje = new Date();
    const hojeInicio = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
    const isVencida = Boolean(statusPagamento === 'A PAGAR' && vencimentoObj && vencimentoObj < hojeInicio);

    const rateio = Array.isArray(despesa.Rateio) && despesa.Rateio.length === 2
        ? despesa.Rateio.map(r => ({
            centro: r.centro,
            percentual: Number(r.percentual) || 0,
            valor: parseCurrencyBR(r.valor)
        }))
        : null;

    return {
        ...despesa,
        CategoriaOriginal: despesa.CategoriaOriginal ?? mapped.categoriaOriginal,
        SubCategoriaOriginal: despesa.SubCategoriaOriginal ?? mapped.subCategoriaOriginal,
        Categoria: mapped.categoria,
        'Sub Categoria': mapped.subCategoria,
        categoriaMigrada: mapped.migrada,
        StatusPagamento: statusPagamento,
        VencimentoObj: vencimentoObj,
        VencimentoIso: vencimentoIso,
        VencimentoBr: vencimentoBr,
        isVencida,
        Autor: despesa.Autor || despesa.autor || '',
        ComprovanteUrl: despesa.ComprovanteUrl || despesa.comprovanteUrl || despesa.comprovante || '',
        JustificativaOutros: despesa.JustificativaOutros || '',
        Rateio: rateio,
        dateIso: despesa.DataObj ? toIsoDate(despesa.DataObj) : ''
    };
}

/**
 * Soma despesas por centro de custo, distribuindo despesas com Rateio
 * proporcionalmente sem alterar o total geral.
 */
export function aggregateByCostCenter(despesas = []) {
    const map = {};
    despesas.forEach(d => {
        const total = Number(d.TotalNum || 0);
        if (Array.isArray(d.Rateio) && d.Rateio.length === 2) {
            const pctSum = d.Rateio.reduce((s, r) => s + (Number(r.percentual) || 0), 0);
            if (Math.abs(pctSum - 100) <= 0.01) {
                const v1 = Math.round(total * (d.Rateio[0].percentual / 100) * 100) / 100;
                const v2 = Math.round((total - v1) * 100) / 100;
                const c1 = d.Rateio[0].centro || d.Categoria || 'Estrutura';
                const c2 = d.Rateio[1].centro || 'Estrutura';
                map[c1] = (map[c1] || 0) + v1;
                map[c2] = (map[c2] || 0) + v2;
                return;
            }
        }
        const cat = d.Categoria || 'Estrutura';
        map[cat] = (map[cat] || 0) + total;
    });
    return map;
}

function descriptionsLookSimilar(a, b) {
    const na = normalizeText(a);
    const nb = normalizeText(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;

    const tokensA = new Set(na.split(/\s+/).filter(t => t.length >= 3));
    const tokensB = new Set(nb.split(/\s+/).filter(t => t.length >= 3));
    if (tokensA.size === 0 || tokensB.size === 0) return false;

    let overlap = 0;
    tokensA.forEach(t => { if (tokensB.has(t)) overlap++; });
    const minSize = Math.min(tokensA.size, tokensB.size);
    return (overlap / minSize) >= 0.5;
}

/**
 * Detecta duplicidade aparente: mesmo dia + mesmo valor (±0,01) + descrição parecida.
 */
export function findDuplicateExpense(existingDespesas = [], candidate = {}, ignoreDocId = null) {
    const candIso = toIsoDate(candidate.dateIso || candidate.Data);
    const candVal = parseCurrencyBR(candidate.total ?? candidate.Total);
    const candDesc = candidate.descricao || candidate.Descrição || '';

    if (!candIso || !candDesc) return null;

    return existingDespesas.find(d => {
        if (ignoreDocId && d.docId === ignoreDocId) return false;
        const dIso = d.dateIso || (d.DataObj ? toIsoDate(d.DataObj) : '');
        if (dIso !== candIso) return false;
        const dVal = Number(d.TotalNum ?? parseCurrencyBR(d.Total));
        if (Math.abs(dVal - candVal) > 0.01) return false;
        return descriptionsLookSimilar(d.Descrição || '', candDesc);
    }) || null;
}

/**
 * Valida uma despesa antes de gravar no Firestore.
 * Retorna `errors` (impedem salvar) e `warnings` (exigem confirmação explícita do usuário).
 */
export function validateExpenseBeforeSave({
    dateIso,
    total,
    categoria,
    subCategoria,
    descricao,
    observacoes = '',
    justificativaOutros = '',
    rateioEnabled = false,
    centro2 = '',
    pct1 = 50,
    pct2 = 50,
    existingDespesas = [],
    ignoreDocId = null,
    referenceYear = new Date().getFullYear()
}) {
    const errors = [];
    const warnings = [];
    const totalNum = parseCurrencyBR(total);
    const dt = parseFlexibleDate(dateIso);

    if (!dt) errors.push('Informe uma data válida para a despesa.');
    if (!categoria) errors.push('Selecione o centro de custo / categoria.');
    if (!subCategoria) errors.push('Selecione a subcategoria.');
    if (!String(descricao || '').trim()) errors.push('Informe a descrição da despesa.');
    if (totalNum < 0) errors.push('O valor da despesa não pode ser negativo.');

    if ((subCategoria === 'Outros' || categoria === 'Outros') && !String(justificativaOutros || observacoes || '').trim()) {
        errors.push('Categoria/Subcategoria "Outros" exige justificativa preenchida.');
    }

    const rateioCheck = validateRateio(rateioEnabled, categoria, pct1, centro2, pct2, totalNum);
    if (!rateioCheck.valid) {
        errors.push(rateioCheck.error);
    }

    if (totalNum === 0) {
        warnings.push('O valor total da despesa é R$ 0,00. Confirma gravar um lançamento zerado?');
    }

    if (dt) {
        const y = dt.getFullYear();
        if (y < MIN_PLAUSIBLE_YEAR || y > referenceYear + 1) {
            warnings.push(`A data informada (${formatDateBR(dt)}) está fora do intervalo plausível (${MIN_PLAUSIBLE_YEAR}–${referenceYear + 1}). Confirma esta data?`);
        }
    }

    const duplicate = findDuplicateExpense(existingDespesas, { dateIso, total: totalNum, descricao }, ignoreDocId);
    if (duplicate) {
        warnings.push(
            `Possível duplicidade detectada: já existe "${duplicate.Descrição}" em ${formatDateBR(duplicate.DataObj || duplicate.Data)} no valor de ${formatCurrencyBRL(duplicate.TotalNum)}. Deseja salvar mesmo assim?`
        );
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
        duplicate,
        rateio: rateioCheck.rateio
    };
}

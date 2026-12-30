/**
 * Módulo compartilhado de normalização e consolidação financeira — Cockpit Agro (Fazenda WM de Jesus)
 * Somente leitura e transformação pura: nunca altera dados originais no Firestore.
 */

export const MONTH_NAMES_PT = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

export const MONTH_SHORT_PT = [
    'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun',
    'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'
];

export function formatCurrencyBRL(value) {
    return (Number(value) || 0)
        .toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
        .replace(/\u00A0/g, ' ');
}

export function formatPercentBR(value, decimals = 1) {
    const formatted = (Number(value) || 0).toLocaleString('pt-BR', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    });
    return `${formatted}%`;
}

export function parseCurrencyBR(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : 0;
    }
    if (value === null || value === undefined || value === '') return 0;

    const cleaned = String(value).replace(/R\$/gi, '').replace(/\s+/g, '').trim();
    if (!cleaned) return 0;

    if (cleaned.includes(',')) {
        const normalized = cleaned.replace(/\./g, '').replace(',', '.');
        const parsed = parseFloat(normalized);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function parseFlexibleDate(value) {
    if (value === null || value === undefined || value === '') return null;

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }

    if (typeof value === 'object') {
        if (typeof value.toDate === 'function') {
            const dt = value.toDate();
            return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt : null;
        }
        if (typeof value.seconds === 'number') {
            const dt = new Date(value.seconds * 1000);
            return Number.isNaN(dt.getTime()) ? null : dt;
        }
        return null;
    }

    if (typeof value === 'string') {
        const str = value.trim();
        if (!str) return null;

        const brMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        if (brMatch) {
            const day = Number(brMatch[1]);
            const month = Number(brMatch[2]);
            const year = Number(brMatch[3]);
            const dt = new Date(year, month - 1, day, 12, 0, 0);
            return Number.isNaN(dt.getTime()) ? null : dt;
        }

        const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (isoMatch) {
            const year = Number(isoMatch[1]);
            const month = Number(isoMatch[2]);
            const day = Number(isoMatch[3]);
            const dt = new Date(year, month - 1, day, 12, 0, 0);
            return Number.isNaN(dt.getTime()) ? null : dt;
        }

        const fallback = new Date(str);
        return Number.isNaN(fallback.getTime()) ? null : fallback;
    }

    return null;
}

export function formatDateBR(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '--/--/----';
    const day = String(dt.getDate()).padStart(2, '0');
    const month = String(dt.getMonth() + 1).padStart(2, '0');
    const year = dt.getFullYear();
    return `${day}/${month}/${year}`;
}

export function formatSyncTime(date = new Date()) {
    const dt = date instanceof Date ? date : new Date(date);
    const hours = String(dt.getHours()).padStart(2, '0');
    const minutes = String(dt.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
}

export function formatPeriodLabel(year, month) {
    return `${MONTH_NAMES_PT[month]}/${year}`;
}

/**
 * Normaliza um documento da coleção `despesas`.
 * Prioriza SEMPRE a data real da despesa (`Data`, `data`, `date`) antes de `Timestamp`,
 * evitando que edições ou importações desloquem a despesa para outro mês.
 */
export function normalizeDespesa(docId, raw = {}) {
    const dataObj =
        parseFlexibleDate(raw.Data) ||
        parseFlexibleDate(raw.data) ||
        parseFlexibleDate(raw.date) ||
        parseFlexibleDate(raw.Timestamp) ||
        parseFlexibleDate(raw.timestamp) ||
        parseFlexibleDate(raw.created_at);

    const totalRaw = raw.Total !== undefined
        ? raw.Total
        : (raw.total !== undefined ? raw.total : (raw.valor !== undefined ? raw.valor : (raw.amount ?? 0)));
    const totalNum = parseCurrencyBR(totalRaw);

    return {
        docId,
        ...raw,
        DataObj: dataObj,
        dataObj,
        TotalNum: totalNum,
        totalNum,
        dataFormatada: formatDateBR(dataObj)
    };
}

export function filterByYearMonth(items, year, month, dateKey = 'dataObj') {
    const filterYear = year === 'all' || year === null || year === undefined ? null : Number(year);
    const filterMonth = month === 'all' || month === null || month === undefined ? null : Number(month);

    return (items || []).filter(item => {
        const dt = item?.[dateKey];
        if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return false;
        if (filterYear !== null && dt.getFullYear() !== filterYear) return false;
        if (filterMonth !== null && dt.getMonth() !== filterMonth) return false;
        return true;
    });
}

export function summarizeDespesasForMonth(despesas, year, month) {
    const items = filterByYearMonth(despesas, year, month, 'DataObj');
    const total = items.reduce((acc, d) => acc + (d.TotalNum || 0), 0);
    return {
        items,
        total,
        count: items.length,
        year: Number(year),
        month: Number(month),
        periodLabel: formatPeriodLabel(Number(year), Number(month))
    };
}

/**
 * Normaliza um registro de `production_records` (Leite Colaborativo).
 * Suporta formato atual (`Data`, `Manha`, `Tarde`, `Producao_Total`, `Preco_Venda`, `Total_Venda`),
 * modal rápido (`Total`, `PrecoLitro`, `Receita`) e legado (`morningLiters`, `afternoonLiters`, `milkPrice`).
 * Calcula faturamento a partir de `litros * preço gravado em cada lançamento`.
 */
export function normalizeLeiteRecord(docId, raw = {}) {
    const dataObj =
        parseFlexibleDate(raw.Data) ||
        parseFlexibleDate(raw.date) ||
        parseFlexibleDate(raw.data) ||
        (typeof docId === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(docId) ? parseFlexibleDate(docId) : null) ||
        parseFlexibleDate(raw.createdAt);

    const semOrdenha = Boolean(raw.semOrdenha || raw.sem_ordenha);
    const manha = semOrdenha ? 0 : parseCurrencyBR(raw.Manha !== undefined ? raw.Manha : (raw.morningLiters ?? 0));
    const tarde = semOrdenha ? 0 : parseCurrencyBR(raw.Tarde !== undefined ? raw.Tarde : (raw.afternoonLiters ?? 0));

    const hasTotalField =
        (raw.Producao_Total !== undefined && raw.Producao_Total !== null && raw.Producao_Total !== '') ||
        (raw.Total !== undefined && raw.Total !== null && raw.Total !== '') ||
        (raw.totalLiters !== undefined && raw.totalLiters !== null && raw.totalLiters !== '');

    const litros = semOrdenha
        ? 0
        : (hasTotalField
            ? parseCurrencyBR(raw.Producao_Total ?? raw.Total ?? raw.totalLiters)
            : (manha + tarde));

    const rawPreco =
        raw.Preco_Venda !== undefined && raw.Preco_Venda !== null && raw.Preco_Venda !== ''
            ? raw.Preco_Venda
            : (raw.PrecoLitro !== undefined && raw.PrecoLitro !== null && raw.PrecoLitro !== ''
                ? raw.PrecoLitro
                : (raw.milkPrice !== undefined && raw.milkPrice !== null && raw.milkPrice !== ''
                    ? raw.milkPrice
                    : (raw.preco !== undefined && raw.preco !== null && raw.preco !== '' ? raw.preco : null)));

    let preco = rawPreco !== null ? parseCurrencyBR(rawPreco) : 0;
    const rawReceita = raw.Total_Venda ?? raw.Receita ?? raw.revenue ?? null;

    if (preco === 0 && rawReceita !== null && litros > 0) {
        preco = parseCurrencyBR(rawReceita) / litros;
    }

    const faturamento = litros * preco;

    return {
        docId,
        date: formatDateBR(dataObj),
        data: formatDateBR(dataObj),
        dataObj,
        dateObj: dataObj,
        manha,
        tarde,
        litros,
        preco,
        faturamento,
        semOrdenha,
        origem: 'Leite Colaborativo',
        origemUrl: 'leite_colaborativo.html',
        somenteLeitura: true
    };
}

/**
 * Normaliza uma venda paga de ovos (`egg_sales`).
 * Retorna `null` se o pedido não estiver com status PAGO.
 */
export function normalizeEggSale(docId, raw = {}) {
    const status = String(raw.status_pagamento || '').toUpperCase().trim();
    if (status !== 'PAGO') return null;

    const dataObj =
        parseFlexibleDate(raw.data_pagamento) ||
        parseFlexibleDate(raw.data_entrega_efetiva) ||
        parseFlexibleDate(raw.data_entrega) ||
        parseFlexibleDate(raw.date) ||
        parseFlexibleDate(raw.data);

    const dateBR = formatDateBR(dataObj);
    const valorNum = parseCurrencyBR(raw.valor_total ?? 0);

    return {
        docId,
        date: dateBR,
        data: dateBR,
        dataObj,
        description: `Venda Ovos - ${raw.cliente || 'Cliente'}`,
        category: 'Venda de Ovos',
        valorNum,
        origem: 'Venda de Ovos',
        origemUrl: 'venda_ovos.html',
        somenteLeitura: true
    };
}

export function normalizeManualRevenue(docId, raw = {}) {
    const dataObj =
        parseFlexibleDate(raw.date) ||
        parseFlexibleDate(raw.data) ||
        parseFlexibleDate(raw.createdAt);

    const dateBR = formatDateBR(dataObj);
    const valorNum = parseCurrencyBR(raw.amount !== undefined ? raw.amount : (raw.valor ?? 0));

    return {
        docId,
        ...raw,
        date: dateBR,
        data: dateBR,
        dataObj,
        description: raw.description || raw.descricao || 'Receita',
        category: raw.category || raw.categoria || 'Outras Receitas',
        paymentMethod: raw.paymentMethod || raw.forma_pagamento || '',
        notes: raw.notes || raw.observacao || raw.obs || '',
        valorNum,
        origem: 'Financeiro (Avulsa)',
        origemUrl: null,
        somenteLeitura: false
    };
}

function normalizeTextUpper(str) {
    return str
        ? String(str).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
        : '';
}

/**
 * Normaliza uma baixa de venda do módulo Rebanho (`animais`).
 * Preparado para consolidar automaticamente assim que o campo de valor estruturado existir na baixa.
 */
export function normalizeBaixaGado(docId, raw = {}) {
    const status = normalizeTextUpper(raw.status_produtivo || raw.motivo_saida);
    if (!status.includes('VENDIDO')) return null;

    const dataObj =
        parseFlexibleDate(raw.data_saida) ||
        parseFlexibleDate(raw.data_baixa) ||
        parseFlexibleDate(raw.data_evento);

    const rawValor =
        raw.valor_venda ??
        raw.valor_baixa ??
        raw.preco_venda ??
        raw.valor_recebido ??
        raw.valorVenda ??
        raw.valor ??
        null;

    const valorNum = rawValor !== null && rawValor !== '' ? parseCurrencyBR(rawValor) : 0;
    const hasValorEstruturado = rawValor !== null && rawValor !== '' && valorNum > 0;
    const dateBR = formatDateBR(dataObj);
    const identificacao = raw.nome || raw.brinco || raw.id || docId;
    const comprador = raw.comprador ? ` (${raw.comprador})` : '';
    const statusRecebimento = String(raw.status_recebimento || 'PAGO').toUpperCase().trim();

    return {
        docId,
        animalId: raw.id || docId,
        date: dateBR,
        data: dateBR,
        dataObj,
        description: `Venda de Gado - ${identificacao}${comprador}`,
        category: 'Venda de Animais / Gado',
        valorNum,
        hasValorEstruturado,
        comprador: raw.comprador || '',
        statusRecebimento,
        pesoBrutoKg: parseCurrencyBR(raw.peso_bruto_kg ?? 0),
        arrobasLiquidas: parseCurrencyBR(raw.arrobas_liquidas ?? 0),
        precoArroba: parseCurrencyBR(raw.preco_arroba ?? 0),
        obs: raw.obs_saida || '',
        origem: 'Rebanho',
        origemUrl: 'registro_animais.html',
        somenteLeitura: true
    };
}

function isGadoCategory(category) {
    const upper = normalizeTextUpper(category);
    return upper.includes('GADO') || upper.includes('ANIMAIS') || upper.includes('ANIMAL');
}

export function isManualCattleRevenue(rev = {}) {
    if (!rev) return false;
    if (isGadoCategory(rev.category || rev.categoria)) return true;
    const desc = normalizeTextUpper(rev.description || rev.descricao);
    if (!desc) return false;
    return /\b(GADO|BEZERRO|BEZERROS|BEZERRA|BEZERRAS|VACA|VACAS|BOI|BOIS|NOVILHA|NOVILHAS|TOURO|GARROTE|REBANHO)\b/.test(desc);
}

export function checkDuplicateCattleRevenue(receitasAvulsas = [], dateValue, category = '', description = '') {
    if (!isManualCattleRevenue({ category, description })) {
        return { isDuplicate: false, existing: [] };
    }
    const dt = parseFlexibleDate(dateValue);
    if (!dt) return { isDuplicate: false, existing: [] };
    const y = dt.getFullYear();
    const m = dt.getMonth();
    const existing = filterByYearMonth(receitasAvulsas, y, m, 'dataObj')
        .filter(r => isManualCattleRevenue(r));
    return {
        isDuplicate: existing.length > 0,
        existing
    };
}

function isOvosCategory(category) {
    return normalizeTextUpper(category).includes('OVOS');
}

function isLeiteCategory(category) {
    return normalizeTextUpper(category).includes('LEITE');
}

/**
 * Consolida todas as origens para um (ano, mês) específico para Balanço e DRE.
 */
export function consolidateFinancialMonth({
    leite = [],
    despesas = [],
    receitasAvulsas = [],
    ovosPagos = [],
    baixasGado = [],
    year,
    month,
    statusOrigens = {}
}) {
    const y = Number(year);
    const m = Number(month);

    const leiteMes = filterByYearMonth(leite, y, m, 'dataObj');
    const leiteProdutivoMes = leiteMes.filter(item => !item.semOrdenha && (item.litros || 0) > 0);
    const fatLeite = leiteProdutivoMes.reduce((acc, item) => acc + (item.faturamento || 0), 0);
    const litrosLeite = leiteProdutivoMes.reduce((acc, item) => acc + (item.litros || 0), 0);

    const ovosMes = filterByYearMonth(ovosPagos, y, m, 'dataObj');
    const fatOvos = ovosMes.reduce((acc, item) => acc + (item.valorNum || 0), 0);

    const avulsasMes = filterByYearMonth(receitasAvulsas, y, m, 'dataObj');
    const gadoAvulsoMes = avulsasMes.filter(r => isManualCattleRevenue(r));
    const fatGadoAvulso = gadoAvulsoMes.reduce((acc, r) => acc + (r.valorNum || 0), 0);

    const baixasGadoMes = filterByYearMonth(baixasGado, y, m, 'dataObj');
    const baixasComValor = baixasGadoMes.filter(b => b.hasValorEstruturado);
    const baixasSemValor = baixasGadoMes.filter(b => !b.hasValorEstruturado);
    const fatGadoRebanho = baixasComValor.reduce((acc, b) => acc + (b.valorNum || 0), 0);
    const fatGado = fatGadoRebanho + fatGadoAvulso;

    const outrasAvulsasMes = avulsasMes.filter(
        r => !isManualCattleRevenue(r) && !isOvosCategory(r.category) && !isLeiteCategory(r.category)
    );
    const fatOutras = outrasAvulsasMes.reduce((acc, r) => acc + (r.valorNum || 0), 0);

    const despResumo = summarizeDespesasForMonth(despesas, y, m);
    const catMap = {};
    despResumo.items.forEach(d => {
        const total = Number(d.TotalNum || 0);
        if (Array.isArray(d.Rateio) && d.Rateio.length === 2) {
            const pctSum = d.Rateio.reduce((s, r) => s + (Number(r.percentual) || 0), 0);
            if (Math.abs(pctSum - 100) <= 0.01) {
                const v1 = Math.round(total * (d.Rateio[0].percentual / 100) * 100) / 100;
                const v2 = Math.round((total - v1) * 100) / 100;
                const c1 = d.Rateio[0].centro || d.Categoria || 'Outros';
                const c2 = d.Rateio[1].centro || 'Outros';
                catMap[c1] = (catMap[c1] || 0) + v1;
                catMap[c2] = (catMap[c2] || 0) + v2;
                return;
            }
        }
        const cat = d.Categoria || 'Outros';
        catMap[cat] = (catMap[cat] || 0) + total;
    });
    const despesasPorCategoria = Object.entries(catMap).sort((a, b) => b[1] - a[1]);

    const receitaBruta = fatLeite + fatGado + fatOvos + fatOutras;
    const totalDespesas = despResumo.total;
    const resultadoLiquido = receitaBruta - totalDespesas;
    const margem = receitaBruta > 0 ? (resultadoLiquido / receitaBruta) * 100 : 0;

    // Verificação explícita de origens não consolidadas (sem zero silencioso)
    const origensNaoConsolidadas = [];

    if (statusOrigens.leite === 'error') {
        origensNaoConsolidadas.push({
            modulo: 'Leite Colaborativo',
            mensagem: 'Produção de leite não consolidada (falha ao sincronizar)',
            url: 'leite_colaborativo.html'
        });
    }
    if (statusOrigens.ovos === 'error') {
        origensNaoConsolidadas.push({
            modulo: 'Venda de Ovos',
            mensagem: 'Venda de ovos não consolidada (falha ao sincronizar)',
            url: 'venda_ovos.html'
        });
    }
    if (statusOrigens.despesas === 'error') {
        origensNaoConsolidadas.push({
            modulo: 'Despesas',
            mensagem: 'Despesas não consolidadas (falha ao sincronizar)',
            url: 'despesas.html'
        });
    }

    let gadoConsolidado = false;
    let gadoAviso = null;
    let gadoManualInfo = null;

    if (gadoAvulsoMes.length > 0) {
        gadoConsolidado = true;
        const datasUnicas = [...new Set(gadoAvulsoMes.map(r => (r.date || '').slice(0, 5)).filter(Boolean))];
        const dataTxt = datasUnicas.length ? ` em ${datasUnicas.join(', ')}` : '';
        gadoManualInfo = `Venda de gado lançada manualmente: ${formatCurrencyBRL(fatGadoAvulso)}${dataTxt}`;
    } else if (statusOrigens.rebanho === 'error') {
        gadoAviso = 'Venda de gado não consolidada (falha ao ler módulo Rebanho)';
    } else if (baixasSemValor.length > 0) {
        gadoAviso = `Venda de gado não consolidada (${baixasSemValor.length} baixa(s) sem valor estruturado no Rebanho)`;
    } else if (baixasComValor.length > 0) {
        gadoConsolidado = true;
    } else {
        gadoAviso = 'Venda de gado não consolidada';
    }

    if (!gadoConsolidado && gadoAviso) {
        origensNaoConsolidadas.push({
            modulo: 'Rebanho',
            mensagem: gadoAviso,
            url: 'registro_animais.html'
        });
    }

    const itensReceitasConsolidados = [
        ...ovosMes,
        ...baixasComValor,
        ...avulsasMes
    ].sort((a, b) => (b.dataObj?.getTime() || 0) - (a.dataObj?.getTime() || 0));

    return {
        year: y,
        month: m,
        periodLabel: formatPeriodLabel(y, m),
        leite: {
            items: leiteProdutivoMes,
            total: fatLeite,
            litros: litrosLeite,
            dias: leiteProdutivoMes.length,
            origem: 'Leite Colaborativo',
            origemUrl: 'leite_colaborativo.html',
            consolidado: statusOrigens.leite !== 'error'
        },
        ovos: {
            items: ovosMes,
            total: fatOvos,
            qtd: ovosMes.length,
            origem: 'Venda de Ovos',
            origemUrl: 'venda_ovos.html',
            consolidado: statusOrigens.ovos !== 'error'
        },
        gado: {
            itemsRebanho: baixasGadoMes,
            itemsComValor: baixasComValor,
            itemsSemValor: baixasSemValor,
            itemsAvulsos: gadoAvulsoMes,
            totalRebanho: fatGadoRebanho,
            totalAvulso: fatGadoAvulso,
            total: fatGado,
            origem: 'Rebanho',
            origemUrl: 'registro_animais.html',
            consolidado: gadoConsolidado,
            aviso: gadoAviso,
            manualInfo: gadoManualInfo
        },
        outras: {
            items: outrasAvulsasMes,
            total: fatOutras,
            origem: 'Financeiro (Avulsas)',
            origemUrl: null
        },
        despesas: {
            items: despResumo.items,
            total: totalDespesas,
            count: despResumo.count,
            porCategoria: despesasPorCategoria,
            origem: 'Despesas',
            origemUrl: `despesas.html?ano=${y}&mes=${m}#despesas`,
            consolidado: statusOrigens.despesas !== 'error'
        },
        receitaBruta,
        totalDespesas,
        resultadoLiquido,
        margem,
        origensNaoConsolidadas,
        itensReceitasConsolidados
    };
}

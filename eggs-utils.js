/**
 * Módulo de regras puras de Venda de Ovos / Granja VOVÓ DJÉ — Cockpit Agro (Fazenda WM de Jesus)
 * Cliente único por telefone normalizado, mesclagem reversível (desfazer),
 * pagamento padrão configurável, fiados com idade, autor/lado automático e produção diária.
 */

import { parseFlexibleDate, parseCurrencyBR, formatDateBR } from './finance-utils.js';

export const DEFAULT_PAYMENT_CONFIG = {
    status_pagamento: 'PAGO',
    forma_pagamento: 'PIX'
};

export function normalizePhoneDigits(raw = '') {
    let digits = String(raw || '').replace(/\D+/g, '');
    if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
        digits = digits.slice(2);
    }
    return digits;
}

export function normalizeNameKey(raw = '') {
    return String(raw || '')
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Chave única de cliente: telefone normalizado (só dígitos com DDD) quando presente (>= 10 dígitos),
 * ou nome normalizado como fallback quando não há telefone.
 */
export function getCustomerUniqueKey({ nome = '', cliente = '', whatsapp = '' } = {}) {
    const digits = normalizePhoneDigits(whatsapp);
    if (digits.length >= 10) return `TEL_${digits}`;
    const nameKey = normalizeNameKey(nome || cliente);
    return nameKey ? `NOME_${nameKey}` : '';
}

export function findExistingCustomer(customers = [], { nome = '', whatsapp = '' } = {}) {
    const targetDigits = normalizePhoneDigits(whatsapp);
    if (targetDigits.length >= 10) {
        const byPhone = customers.find(c => normalizePhoneDigits(c.whatsapp) === targetDigits);
        if (byPhone) return byPhone;
    }

    const targetName = normalizeNameKey(nome);
    if (targetName) {
        const byName = customers.find(c => {
            if (normalizeNameKey(c.nome || c.cliente) !== targetName) return false;
            const cDigits = normalizePhoneDigits(c.whatsapp);
            if (targetDigits.length >= 10 && cDigits.length >= 10 && cDigits !== targetDigits) return false;
            return true;
        });
        if (byName) return byName;
    }

    return null;
}

export function searchCustomersFast(customers = [], queryText = '', limit = 10) {
    const qName = normalizeNameKey(queryText);
    const qDigits = normalizePhoneDigits(queryText);
    if (!qName && !qDigits) return [];

    const seen = new Set();
    const matches = [];

    for (const c of customers) {
        const key = getCustomerUniqueKey(c);
        if (!key || seen.has(key)) continue;

        const cName = normalizeNameKey(c.nome || c.cliente);
        const cDigits = normalizePhoneDigits(c.whatsapp);

        let score = 0;
        if (qDigits.length >= 3 && cDigits.includes(qDigits)) {
            score = cDigits.startsWith(qDigits) ? 3 : 2;
        }
        if (qName && cName.includes(qName)) {
            score = Math.max(score, cName.startsWith(qName) ? 3 : 1);
        }

        if (score > 0) {
            seen.add(key);
            matches.push({ customer: c, score });
        }
    }

    return matches
        .sort((a, b) => b.score - a.score || (b.customer.totalPedidos || 0) - (a.customer.totalPedidos || 0))
        .slice(0, limit)
        .map(m => m.customer);
}

/**
 * Consolida clientes a partir de `egg_sales` e `egg_customers` usando telefone normalizado
 * como chave primária (evitando duplicidades por variação de nome com o mesmo telefone).
 */
export function buildConsolidatedCustomers(vendas = [], clientesDocs = []) {
    const mapa = new Map();

    const ensureEntry = ({ nome, whatsapp, docId = null }) => {
        const key = getCustomerUniqueKey({ nome, whatsapp });
        if (!key) return null;
        if (!mapa.has(key)) {
            mapa.set(key, {
                uniqueKey: key,
                nome: String(nome || '').trim(),
                whatsapp: String(whatsapp || '').trim(),
                phoneDigits: normalizePhoneDigits(whatsapp),
                docIds: docId ? [docId] : [],
                saleIds: [],
                totalGasto: 0,
                totalPedidos: 0,
                pedidosConcluidos: 0,
                comprados_30: 0,
                comprados_12: 0,
                comprados_10: 0,
                ajuste_30: 0,
                ajuste_12: 0,
                ajuste_10: 0,
                brindes_entregues_30: 0,
                brindes_entregues_12: 0,
                brindes_entregues_10: 0,
                historico_brindes: [],
                responsavel: ''
            });
        } else {
            const entry = mapa.get(key);
            if (docId && !entry.docIds.includes(docId)) entry.docIds.push(docId);
            if (!entry.whatsapp && whatsapp) {
                entry.whatsapp = String(whatsapp).trim();
                entry.phoneDigits = normalizePhoneDigits(whatsapp);
            }
            if (!entry.nome && nome) entry.nome = String(nome).trim();
        }
        return mapa.get(key);
    };

    // 1. Clientes cadastrados
    clientesDocs.forEach(cf => {
        const entry = ensureEntry({ nome: cf.nome, whatsapp: cf.whatsapp, docId: cf.id });
        if (!entry) return;
        entry.ajuste_30 += Number(cf.ajuste_30 || 0);
        entry.ajuste_12 += Number(cf.ajuste_12 || 0);
        entry.ajuste_10 += Number(cf.ajuste_10 || 0);
        entry.brindes_entregues_30 += Number(cf.brindes_entregues_30 || 0);
        entry.brindes_entregues_12 += Number(cf.brindes_entregues_12 || 0);
        entry.brindes_entregues_10 += Number(cf.brindes_entregues_10 || 0);
        if (Array.isArray(cf.historico_brindes)) {
            entry.historico_brindes.push(...cf.historico_brindes);
        }
        if (cf.responsavel && !entry.responsavel) entry.responsavel = cf.responsavel;
    });

    // 2. Vendas
    vendas.forEach(v => {
        if (!v || (!v.cliente && !v.whatsapp)) return;
        const entry = ensureEntry({ nome: v.cliente, whatsapp: v.whatsapp });
        if (!entry) return;

        if (v.id && !entry.saleIds.includes(v.id)) entry.saleIds.push(v.id);
        entry.totalPedidos += 1;
        if (v.responsavel && !entry.responsavel) entry.responsavel = v.responsavel;

        const stEntrega = normalizeNameKey(v.status_entrega);
        const stPagamento = normalizeNameKey(v.status_pagamento);
        if (stEntrega === 'ENTREGUE' && stPagamento === 'PAGO') {
            entry.pedidosConcluidos += 1;
            entry.totalGasto += parseCurrencyBR(v.valor_total);
            entry.comprados_30 += Number(v.qtd_cartela_30 || 0);
            entry.comprados_12 += Number(v.qtd_duzia_12 || 0);
            entry.comprados_10 += Number(v.qtd_dezena_10 || 0);
        }
    });

    return Array.from(mapa.values()).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

/**
 * Gera plano determinístico e reversível para mesclar `duplicateCustomer` dentro de `primaryCustomer`,
 * preservando TODAS as vendas, telefone e fidelidade, com snapshot para Desfazer.
 */
export function buildCustomerMergePlan(primaryCustomer, duplicateCustomer, allSales = []) {
    if (!primaryCustomer || !duplicateCustomer) {
        throw new Error('Selecione dois clientes válidos para mesclar.');
    }
    if (primaryCustomer.uniqueKey === duplicateCustomer.uniqueKey) {
        throw new Error('Selecione dois clientes diferentes para mesclar.');
    }

    const dupKey = duplicateCustomer.uniqueKey;
    const mergedName = primaryCustomer.nome;
    const mergedPhone = primaryCustomer.whatsapp || duplicateCustomer.whatsapp || '';

    const affectedSales = allSales.filter(v => getCustomerUniqueKey({ cliente: v.cliente, whatsapp: v.whatsapp }) === dupKey);
    const salesBefore = affectedSales.map(v => ({
        id: v.id,
        cliente: v.cliente || '',
        whatsapp: v.whatsapp || ''
    }));
    const salesUpdates = affectedSales.map(v => ({
        id: v.id,
        cliente: mergedName,
        whatsapp: mergedPhone
    }));

    const mergedCustomer = {
        ...primaryCustomer,
        nome: mergedName,
        whatsapp: mergedPhone,
        phoneDigits: normalizePhoneDigits(mergedPhone),
        totalPedidos: (primaryCustomer.totalPedidos || 0) + (duplicateCustomer.totalPedidos || 0),
        pedidosConcluidos: (primaryCustomer.pedidosConcluidos || 0) + (duplicateCustomer.pedidosConcluidos || 0),
        totalGasto: Number(((primaryCustomer.totalGasto || 0) + (duplicateCustomer.totalGasto || 0)).toFixed(2)),
        comprados_30: (primaryCustomer.comprados_30 || 0) + (duplicateCustomer.comprados_30 || 0),
        comprados_12: (primaryCustomer.comprados_12 || 0) + (duplicateCustomer.comprados_12 || 0),
        comprados_10: (primaryCustomer.comprados_10 || 0) + (duplicateCustomer.comprados_10 || 0),
        ajuste_30: (primaryCustomer.ajuste_30 || 0) + (duplicateCustomer.ajuste_30 || 0),
        ajuste_12: (primaryCustomer.ajuste_12 || 0) + (duplicateCustomer.ajuste_12 || 0),
        ajuste_10: (primaryCustomer.ajuste_10 || 0) + (duplicateCustomer.ajuste_10 || 0),
        brindes_entregues_30: (primaryCustomer.brindes_entregues_30 || 0) + (duplicateCustomer.brindes_entregues_30 || 0),
        brindes_entregues_12: (primaryCustomer.brindes_entregues_12 || 0) + (duplicateCustomer.brindes_entregues_12 || 0),
        brindes_entregues_10: (primaryCustomer.brindes_entregues_10 || 0) + (duplicateCustomer.brindes_entregues_10 || 0),
        historico_brindes: [
            ...(primaryCustomer.historico_brindes || []),
            ...(duplicateCustomer.historico_brindes || [])
        ]
    };

    const undoSnapshot = {
        createdAt: new Date().toISOString(),
        primaryBefore: { ...primaryCustomer },
        duplicateBefore: { ...duplicateCustomer },
        salesBefore
    };

    return {
        mergedCustomer,
        salesUpdates,
        duplicateDocIds: [...(duplicateCustomer.docIds || [])],
        undoSnapshot
    };
}

/**
 * Lista encomendas fiadas (não pagas e não canceladas) com valor e idade em dias.
 */
export function buildOpenReceivablesList(vendas = [], referenceDate = new Date()) {
    const refDt = parseFlexibleDate(referenceDate) || new Date();
    const refMid = new Date(refDt.getFullYear(), refDt.getMonth(), refDt.getDate(), 12, 0, 0);

    const items = [];
    vendas.forEach(v => {
        const stPgto = normalizeNameKey(v.status_pagamento);
        const stEnt = normalizeNameKey(v.status_entrega);
        if (stPgto === 'PAGO' || stEnt === 'CANCELADO') return;

        const baseDt = parseFlexibleDate(v.data_entrega) || parseFlexibleDate(v.created_at);
        const baseMid = baseDt ? new Date(baseDt.getFullYear(), baseDt.getMonth(), baseDt.getDate(), 12, 0, 0) : refMid;
        const idadeDias = Math.max(0, Math.floor((refMid - baseMid) / 86400000));
        const valor = parseCurrencyBR(v.valor_total);

        items.push({
            id: v.id,
            cliente: v.cliente || 'Cliente',
            whatsapp: v.whatsapp || '',
            responsavel: v.responsavel || '',
            dataEntrega: formatDateBR(baseDt),
            idadeDias,
            valor
        });
    });

    items.sort((a, b) => b.idadeDias - a.idadeDias || b.valor - a.valor);
    const totalValor = items.reduce((s, i) => s + i.valor, 0);
    return {
        items,
        totalValor: Number(totalValor.toFixed(2)),
        count: items.length
    };
}

/**
 * Detecta automaticamente autor e lado societário a partir do usuário Google autenticado.
 */
export function detectPartnerSideFromUser(user = null) {
    const autorNome = user?.displayName || user?.email || 'Sócio';
    const autorEmail = user?.email || '';
    const joined = normalizeNameKey(`${autorNome} ${autorEmail}`);

    let lado = '';
    if (joined.includes('WILKSON') || joined.includes('JOSY')) {
        lado = 'WILKSON_JOSY';
    } else if (joined.includes('JARDEILSON') || joined.includes('NORMA')) {
        lado = 'NORMA_JARDEILSON';
    }

    return { autorNome, autorEmail, lado };
}

/**
 * Normaliza registro de produção diária de ovos (`egg_production`).
 */
export function normalizeEggProduction(docId, raw = {}) {
    const dt = parseFlexibleDate(raw.data || raw.date || docId);
    const dateIso = dt
        ? `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
        : String(docId || '');
    const quantidadeOvos = Math.max(0, Math.round(Number(raw.quantidade_ovos ?? raw.ovos ?? 0) || 0));

    return {
        docId: docId || dateIso,
        dateIso,
        dataObj: dt,
        dataBr: formatDateBR(dt),
        quantidadeOvos,
        cartelas30: Math.floor(quantidadeOvos / 30),
        ovosAvulsos: quantidadeOvos % 30,
        obs: String(raw.obs || '').trim(),
        autor: String(raw.autor || '').trim()
    };
}

export function summarizeEggProductionMonth(records = [], year, monthIndex) {
    const y = Number(year);
    const m = Number(monthIndex);
    const filtered = records.filter(r => r.dataObj && r.dataObj.getFullYear() === y && r.dataObj.getMonth() === m);
    const totalOvos = filtered.reduce((s, r) => s + (r.quantidadeOvos || 0), 0);
    const diasLancados = filtered.filter(r => (r.quantidadeOvos || 0) > 0).length;
    const mediaDia = diasLancados > 0 ? totalOvos / diasLancados : 0;

    return {
        items: filtered.sort((a, b) => b.dateIso.localeCompare(a.dateIso)),
        totalOvos,
        cartelas30: Math.floor(totalOvos / 30),
        diasLancados,
        mediaDia: Number(mediaDia.toFixed(1))
    };
}

function levenshteinDistance(a = '', b = '') {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[m][n];
}

/**
 * Sugere pares de clientes possivelmente duplicados:
 * 1) Telefone normalizado igual (alta confiança)
 * 2) Nome muito parecido (Levenshtein <= 2 ou prefixo/primeiro nome idêntico)
 * Sempre para confirmação explícita do usuário — nunca mescla automaticamente.
 */
export function findSuggestedDuplicateCustomerPairs(customers = []) {
    const list = (customers || []).filter(c => c && (c.nome || c.cliente));
    const pairs = [];
    const seenPairs = new Set();

    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i];
            const b = list[j];
            const keyA = a.uniqueKey || a.id || `idx_${i}`;
            const keyB = b.uniqueKey || b.id || `idx_${j}`;
            if (keyA === keyB) continue;

            const pairId = [keyA, keyB].sort().join('||');
            if (seenPairs.has(pairId)) continue;

            const phoneA = normalizePhoneDigits(a.whatsapp || a.phoneDigits);
            const phoneB = normalizePhoneDigits(b.whatsapp || b.phoneDigits);
            const nameA = normalizeNameKey(a.nome || a.cliente);
            const nameB = normalizeNameKey(b.nome || b.cliente);
            if (!nameA || !nameB) continue;

            let reason = null;
            let confidence = null;
            let reasonLabel = '';

            if (phoneA.length >= 10 && phoneB.length >= 10 && phoneA === phoneB) {
                reason = 'TELEFONE_IGUAL';
                confidence = 'alta';
                reasonLabel = 'Mesmo telefone normalizado';
            } else {
                const tokensA = nameA.split(' ').filter(Boolean);
                const tokensB = nameB.split(' ').filter(Boolean);
                const firstA = tokensA[0] || '';
                const firstB = tokensB[0] || '';

                const exactFullOrPrefix =
                    nameA === nameB ||
                    (firstA.length >= 4 && firstA === firstB && (tokensA.length === 1 || tokensB.length === 1));

                const distFull = (nameA.length >= 5 && nameB.length >= 5 && Math.abs(nameA.length - nameB.length) <= 2)
                    ? levenshteinDistance(nameA, nameB)
                    : 99;
                const distFirst = (firstA.length >= 5 && firstB.length >= 5 && Math.abs(firstA.length - firstB.length) <= 2 && tokensA.length === 1 && tokensB.length === 1)
                    ? levenshteinDistance(firstA, firstB)
                    : 99;

                // Ignorar quando ambos têm telefones diferentes explícitos
                const phonesConflict = phoneA.length >= 10 && phoneB.length >= 10 && phoneA !== phoneB;

                if (!phonesConflict && (exactFullOrPrefix || distFull <= 2 || distFirst <= 2)) {
                    reason = 'NOME_PARECIDO';
                    confidence = 'media';
                    reasonLabel = exactFullOrPrefix ? 'Nome muito parecido (variação/complemento)' : 'Nome muito parecido (possível erro de digitação)';
                }
            }

            if (reason) {
                seenPairs.add(pairId);
                pairs.push({
                    id: `dup_${pairId}`,
                    primary: (a.totalPedidos || 0) >= (b.totalPedidos || 0) ? a : b,
                    duplicate: (a.totalPedidos || 0) >= (b.totalPedidos || 0) ? b : a,
                    reason,
                    confidence,
                    reasonLabel,
                    titulo: `${a.nome || a.cliente} × ${b.nome || b.cliente}`
                });
            }
        }
    }

    return pairs.sort((x, y) => (x.confidence === 'alta' ? -1 : 1) - (y.confidence === 'alta' ? -1 : 1));
}

/**
 * Módulo de regras puras do Rebanho & Gado Pro — Cockpit Agro (Fazenda WM de Jesus)
 * Calculadora de venda (arroba líquida), regras de nascimento, transições de status
 * e motor de saneamento assistido (somente leitura sobre os dados existentes).
 */

import {
    parseFlexibleDate,
    parseCurrencyBR,
    formatDateBR
} from './finance-utils.js';

export const MAX_PLAUSIBLE_STAGE_DAYS = 450;
export const RECENT_BIRTH_LACTATION_DAYS = 60;
export const KG_PER_NET_ARROBA = 30;

function normalizeUpper(str) {
    return str
        ? String(str).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
        : '';
}

function toMidday(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0);
}

/**
 * Calcula arroba líquida (peso bruto ÷ 30) e valor total (arrobas × preço/@).
 */
export function calculateCattleSaleValue(pesoBrutoKg, precoArroba) {
    const peso = parseCurrencyBR(pesoBrutoKg);
    const preco = parseCurrencyBR(precoArroba);
    if (peso <= 0 || preco <= 0) {
        return { pesoBrutoKg: Math.max(0, peso), precoArroba: Math.max(0, preco), arrobasLiquidas: 0, valorTotal: 0 };
    }
    const arrobasLiquidas = peso / KG_PER_NET_ARROBA;
    const valorTotal = Math.round(arrobasLiquidas * preco * 100) / 100;
    return {
        pesoBrutoKg: peso,
        precoArroba: preco,
        arrobasLiquidas: Math.round(arrobasLiquidas * 100) / 100,
        valorTotal
    };
}

/**
 * Sugere ID do bezerro no padrão da fazenda: F + número da mãe (ex.: 097 -> F097).
 */
export function suggestCalfId(motherId = '') {
    const raw = String(motherId || '').toUpperCase().trim();
    if (!raw) return '';
    if (raw.startsWith('F') && /^F\d+/.test(raw)) return raw;
    const digitsMatch = raw.match(/(\d+[A-Z]?)$/);
    if (digitsMatch) return `F${digitsMatch[1]}`;
    return `F${raw.replace(/^VACA[-_\s]*/i, '')}`;
}

/**
 * Decide se a mãe deve entrar automaticamente em lactação após o parto.
 * Só entra automaticamente se o nascimento for recente (<= 60 dias).
 * Em partos retroativos (> 60 dias), requer confirmação explícita do usuário.
 */
export function shouldMotherEnterLactation(birthDateIso, referenceDate = new Date(), maxDays = RECENT_BIRTH_LACTATION_DAYS) {
    const birthDt = parseFlexibleDate(birthDateIso);
    const refDt = parseFlexibleDate(referenceDate) || new Date();
    if (!birthDt) {
        return { autoLactation: false, isRetroactive: true, daysAgo: null };
    }
    const diffDays = Math.floor((toMidday(refDt) - toMidday(birthDt)) / 86400000);
    const isRetroactive = diffDays > maxDays;
    return {
        autoLactation: diffDays >= 0 && !isRetroactive,
        isRetroactive,
        daysAgo: diffDays
    };
}

/**
 * Valida coerência de transição de status produtivo e datas:
 * LACTAÇÃO -> SECA -> PARTO -> LACTAÇÃO.
 */
export function validateStatusTransition(currentStatus, targetStatus, lastEventDate, newEventDate) {
    const cur = normalizeUpper(currentStatus);
    const tgt = normalizeUpper(targetStatus);
    const lastDt = parseFlexibleDate(lastEventDate);
    const newDt = parseFlexibleDate(newEventDate);
    const warnings = [];

    if (!newDt) {
        return { valid: false, warnings: ['Informe uma data válida para o evento.'] };
    }

    if (lastDt && toMidday(newDt) < toMidday(lastDt)) {
        warnings.push(`A nova data (${formatDateBR(newDt)}) é anterior à última data registrada (${formatDateBR(lastDt)}).`);
    }

    if (cur.includes('SECA') && tgt.includes('SECA')) {
        warnings.push('Animal já está com status SECA.');
    }
    if (cur.includes('LACTA') && tgt.includes('LACTA')) {
        warnings.push('Animal já está em LACTAÇÃO.');
    }

    return {
        valid: true,
        warnings
    };
}

/**
 * Avalia alertas de lactação/seca ignorando animais com `data_desconhecida: true`
 * ou sem data, evitando alertas fictícios e informando quantos ficaram fora do cálculo.
 */
export function evaluateLactationAlerts(ativos = [], referenceDate = new Date()) {
    const refMid = toMidday(parseFlexibleDate(referenceDate) || new Date());
    const alertasSecagem = [];
    const cronograma = [];
    let ignoradosSemData = 0;

    ativos.forEach(a => {
        const st = normalizeUpper(a.status_produtivo);
        const isLact = st.includes('LACTA');
        const isSeca = st.includes('SECA');
        if (!isLact && !isSeca) return;

        const statusLabel = isLact ? 'LACTAÇÃO' : 'SECA';
        if (a.data_desconhecida) {
            ignoradosSemData++;
            cronograma.push({
                id: a.id,
                status: statusLabel,
                diasNum: -1,
                diasStr: 'Data desconhecida',
                dataDesconhecida: true
            });
            return;
        }

        const dt = parseFlexibleDate(a.data_evento);
        if (!dt) {
            ignoradosSemData++;
            cronograma.push({
                id: a.id,
                status: statusLabel,
                diasNum: -1,
                diasStr: 'Data N/D',
                dataDesconhecida: false
            });
            return;
        }

        const dias = Math.floor((refMid - toMidday(dt)) / 86400000);
        const implausivel = dias > MAX_PLAUSIBLE_STAGE_DAYS || dias < 0;

        if (isLact && dias > 300 && dias <= MAX_PLAUSIBLE_STAGE_DAYS) {
            alertasSecagem.push({ id: a.id, dias });
        }

        cronograma.push({
            id: a.id,
            status: statusLabel,
            diasNum: dias,
            diasStr: implausivel ? `${dias} dias (revisar)` : `${dias} dias`,
            implausivel
        });
    });

    return {
        alertasSecagem,
        cronograma,
        ignoradosSemData
    };
}

/**
 * Monta a lista de pendências do Saneamento Assistido (somente leitura):
 * - DATA_ND: vaca em lactação/seca sem data_evento (e não marcada como data_desconhecida)
 * - STAGE_OVER_450: lactação ou seca > 450 dias
 * - SEXO_PENDENTE: animal sem sexo ou com sexo "A CONFIRMAR"
 * - BAIXA_SEM_DATA: animal baixado sem data_saida
 * - VENDA_SEM_VALOR: animal vendido sem valor_venda estruturado (> 0)
 * - STATUS_INCOERENTE: data_evento no futuro (> hoje)
 */
export function buildHerdSanitationList(ativos = [], baixados = [], referenceDate = new Date()) {
    const refMid = toMidday(parseFlexibleDate(referenceDate) || new Date());
    const issues = [];

    ativos.forEach(a => {
        if (a.classificacao === 'SUBSTITUICAO') return;
        const st = normalizeUpper(a.status_produtivo);
        const sexo = normalizeUpper(a.tipo);

        if (!sexo || sexo === 'A CONFIRMAR' || sexo === 'N/D' || sexo === 'INDEFINIDO') {
            issues.push({
                id: a.id,
                animal: a,
                scope: 'ATIVO',
                type: 'SEXO_PENDENTE',
                label: 'Sexo não classificado / a confirmar',
                detail: `Atual: ${a.tipo || 'vazio'}`
            });
        }

        if (st.includes('LACTA') || st.includes('SECA')) {
            if (!a.data_desconhecida) {
                const dt = parseFlexibleDate(a.data_evento);
                if (!dt) {
                    issues.push({
                        id: a.id,
                        animal: a,
                        scope: 'ATIVO',
                        type: 'DATA_ND',
                        label: `${st.includes('LACTA') ? 'Lactação' : 'Seca'} com data N/D`,
                        detail: 'Informe a data do último evento ou marque como "Data desconhecida".'
                    });
                } else {
                    const dias = Math.floor((refMid - toMidday(dt)) / 86400000);
                    if (dias > MAX_PLAUSIBLE_STAGE_DAYS) {
                        issues.push({
                            id: a.id,
                            animal: a,
                            scope: 'ATIVO',
                            type: 'STAGE_OVER_450',
                            label: `${st.includes('LACTA') ? 'Lactação' : 'Seca'} há ${dias} dias (> 450d)`,
                            detail: `Última data: ${formatDateBR(dt)} — revisar status ou data.`
                        });
                    } else if (dias < 0) {
                        issues.push({
                            id: a.id,
                            animal: a,
                            scope: 'ATIVO',
                            type: 'STATUS_INCOERENTE',
                            label: 'Status com data futura incoerente',
                            detail: `Data registrada: ${formatDateBR(dt)}`
                        });
                    }
                }
            }
        }
    });

    baixados.forEach(a => {
        const st = normalizeUpper(a.status_produtivo);
        const dtSaida = parseFlexibleDate(a.data_saida);

        if (!dtSaida) {
            issues.push({
                id: a.id,
                animal: a,
                scope: 'BAIXADO',
                type: 'BAIXA_SEM_DATA',
                label: 'Baixa sem data registrada',
                detail: `Motivo: ${a.status_produtivo || 'Baixado'}`
            });
        }

        if (st.includes('VENDIDO')) {
            const val = parseCurrencyBR(a.valor_venda ?? a.valor_baixa ?? a.preco_venda ?? 0);
            if (val <= 0) {
                issues.push({
                    id: a.id,
                    animal: a,
                    scope: 'BAIXADO',
                    type: 'VENDA_SEM_VALOR',
                    label: 'Venda sem valor estruturado',
                    detail: a.obs_saida ? `Obs: ${a.obs_saida}` : 'Preencha peso/arroba ou valor total para consolidar no Financeiro.'
                });
            }
        }
    });

    return issues;
}

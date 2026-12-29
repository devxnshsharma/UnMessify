/* ========================================
   UNMESSIFY - Core Application Logic
   ======================================== */

// ==========================================
// CONSTANTS & CONFIGURATION
// ==========================================
const DAY_MS = 86400000;
const STORAGE_KEY = 'unmessify_state_v1';
const ITEM_PRICES = {
    veg: { min: 30, max: 80 },
    paneer: { min: 60, max: 120 },
    chicken: { min: 80, max: 150 },
    dessert: { min: 30, max: 60 },
    beverage: { min: 20, max: 50 },
    other: { min: 20, max: 100 }
};

// ==========================================
// DATA MODELS
// ==========================================

/**
 * Create a new user profile
 * @returns {Object} Default user profile
 */
function createDefaultProfile() {
    const today = new Date();
    const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();

    return {
        userType: 'hostel_student',
        monthlyCredits: 6000,
        monthDays: daysInMonth,
        startDate: formatDate(startOfMonth),
        preferences: {
            riskTolerance: 'medium',
            weekendBoost: false,
            examMode: false,
            maxSpendPerDay: null,
            vegetarian: false,
            notificationThresholds: {
                warning: 0.7,
                danger: 0.9
            }
        }
    };
}

/**
 * Create a new expense entry
 * @param {Object} data - Expense data
 * @returns {Object} Expense entry with generated ID
 */
function createExpenseEntry(data) {
    return {
        id: data.id ?? generateUUID(),
        date: data.date,
        mealType: data.mealType || 'lunch',
        itemType: data.itemType || 'veg',
        quantity: parseInt(data.quantity) || 1,
        cost: parseFloat(data.cost) || 0,
        notes: data.notes || null
    };
}

/**
 * Compute derived data from profile and expenses
 * @param {Object} profile - User profile
 * @param {Array} expenses - Array of expense entries
 * @returns {Object} Derived data
 */
function computeDerivedData(profile, expenses, today = new Date()) {
    const todayStr = formatDate(today);
    const endDate = addDays(profile.startDate, profile.monthDays - 1);
    const daysElapsed = Math.min(profile.monthDays, Math.max(0, dayDifference(todayStr, profile.startDate) + 1));
    const remainingDays = profile.monthDays - daysElapsed;
    const inCycle = todayStr >= profile.startDate && todayStr <= endDate;
    const cycleExpenses = expenses.filter(exp => exp.date >= profile.startDate && exp.date <= endDate);
    expenses = cycleExpenses;

    // Calculate totals
    const totalSpent = expenses.reduce((sum, exp) => sum + exp.cost, 0);
    const remainingCredits = Math.max(0, profile.monthlyCredits - totalSpent);

    // Calculate today's spend
    const todayExpenses = expenses.filter(exp => exp.date === todayStr);
    const todaySpend = todayExpenses.reduce((sum, exp) => sum + exp.cost, 0);

    // Calculate burn rates
    const burnRateOverall = daysElapsed > 0 ? totalSpent / daysElapsed : 0;
    const burnRate7d = calculateBurnRateWindow(expenses, 7, profile.startDate, todayStr);
    const burnRate3d = calculateBurnRateWindow(expenses, 3, profile.startDate, todayStr);

    // Calculate target burn rate (ideal daily spend)
    const targetBurnRate = profile.monthlyCredits / profile.monthDays;

    // Calculate daily safe limit with adaptive logic
    const dailySafeLimit = calculateDailySafeLimit(profile, {
        remainingCredits: Math.max(0, profile.monthlyCredits - totalSpent + todaySpend),
        remainingDays: inCycle ? remainingDays + 1 : 0,
        averageDailySpend: daysElapsed > 1 ? (totalSpent - todaySpend) / (daysElapsed - 1) : 0,
        targetBurnRate
    }, today);

    // Predict exhaustion date
    const { predictedExhaustionDate, daysUntilExhaustion } = predictExhaustionDate(
        remainingCredits,
        burnRate7d > 0 ? burnRate7d : burnRateOverall,
        today,
        endDate
    );

    // Calculate surplus or deficit at month end
    const projectedTotalSpend = burnRateOverall * profile.monthDays;
    const surplusOrDeficit = profile.monthlyCredits - projectedTotalSpend;

    // Determine risk level
    const riskLevel = determineRiskLevel(
        totalSpent,
        profile.monthlyCredits,
        daysElapsed,
        profile.monthDays,
        daysUntilExhaustion,
        remainingDays,
        profile.preferences.notificationThresholds
    );

    // Ratios for display
    const creditsUsedRatio = profile.monthlyCredits > 0 ? totalSpent / profile.monthlyCredits : 0;
    const timeElapsedRatio = profile.monthDays > 0 ? daysElapsed / profile.monthDays : 0;

    // Confidence level for predictions
    const confidenceLevel = determineConfidenceLevel(expenses.length, daysElapsed);

    return {
        today: todayStr,
        daysElapsed,
        remainingDays,
        totalSpent,
        remainingCredits,
        todaySpend,
        dailySafeLimit,
        averageDailySpend: burnRateOverall,
        burnRate7d,
        burnRate3d,
        burnRateOverall,
        targetBurnRate,
        predictedExhaustionDate,
        daysUntilExhaustion,
        riskLevel,
        surplusOrDeficit,
        creditsUsedRatio,
        timeElapsedRatio,
        confidenceLevel,
        endDate,
        cycleExpenses
    };
}

// ==========================================
// CALCULATION FUNCTIONS
// ==========================================

/**
 * Calculate burn rate for a specific window of days
 */
function calculateBurnRateWindow(expenses, windowDays, startDate, today) {
    const windowStart = addDays(today, 1 - windowDays);
    const effectiveStart = windowStart > startDate ? windowStart : startDate;
    const windowTotal = expenses
        .filter(expense => expense.date >= effectiveStart && expense.date <= today)
        .reduce((sum, expense) => sum + expense.cost, 0);
    return windowTotal / Math.max(1, dayDifference(today, effectiveStart) + 1);
}

/**
 * Calculate adaptive daily safe limit
 */
function calculateDailySafeLimit(profile, derivedBase, today = new Date()) {
    const { remainingCredits, remainingDays, averageDailySpend, targetBurnRate } = derivedBase;

    if (remainingDays <= 0) return 0;

    // Base calculation: simple division
    let base = remainingCredits / remainingDays;

    // Adaptive adjustment: if spending higher than ideal, reduce limit
    if (averageDailySpend > 0 && targetBurnRate > 0 && averageDailySpend > targetBurnRate) {
        const overshootRatio = averageDailySpend / targetBurnRate;
        // Apply a dampening factor (not full overshoot correction)
        base = base / Math.pow(overshootRatio, 0.5);
    }

    // Apply risk tolerance factor
    const toleranceFactors = {
        low: 0.85,
        medium: 1.0,
        high: 1.1
    };
    const factor = toleranceFactors[profile.preferences.riskTolerance] || 1.0;
    base = base * factor;

    // Apply weekend boost if enabled and it's a weekend
    const isWeekend = today.getDay() === 0 || today.getDay() === 6;
    if (profile.preferences.weekendBoost && isWeekend) {
        base = base * 1.15; // 15% boost on weekends
    }

    // Apply exam mode if enabled (slightly higher limit for snacks)
    if (profile.preferences.examMode) {
        base = base * 1.05;
    }

    // Apply user-defined cap if set
    const rounded = Math.max(0, Math.round(base));
    return profile.preferences.maxSpendPerDay > 0
        ? Math.min(rounded, profile.preferences.maxSpendPerDay)
        : rounded;
}

/**
 * Predict credit exhaustion date
 */
function predictExhaustionDate(remainingCredits, burnRate, today, endDate) {
    if (remainingCredits <= 0) {
        return {
            predictedExhaustionDate: formatDate(today),
            daysUntilExhaustion: 0
        };
    }

    if (burnRate <= 0) {
        return {
            predictedExhaustionDate: null,
            daysUntilExhaustion: Infinity
        };
    }

    const daysUntilExhaustion = Math.ceil(remainingCredits / burnRate);
    const exhaustionDate = new Date(today);
    exhaustionDate.setDate(exhaustionDate.getDate() + daysUntilExhaustion);

    return {
        predictedExhaustionDate: formatDate(exhaustionDate),
        daysUntilExhaustion
    };
}

/**
 * Determine risk level based on multiple factors
 */
function determineRiskLevel(totalSpent, monthlyCredits, daysElapsed, monthDays, daysUntilExhaustion, remainingDays, thresholds) {
    const creditsUsedRatio = monthlyCredits > 0 ? totalSpent / monthlyCredits : 0;
    const timeElapsedRatio = monthDays > 0 ? daysElapsed / monthDays : 0;

    // Check if exhaustion will happen before month end
    if (daysUntilExhaustion !== Infinity && daysUntilExhaustion < remainingDays - 3) {
        return 'danger';
    }

    // Check against thresholds
    if (creditsUsedRatio >= thresholds.danger) {
        return 'danger';
    }

    if (creditsUsedRatio >= thresholds.warning) {
        return 'watch';
    }

    // Spending faster than time passing
    if (creditsUsedRatio > timeElapsedRatio + 0.15) {
        return 'danger';
    }

    if (creditsUsedRatio > timeElapsedRatio + 0.05) {
        return 'watch';
    }

    return 'safe';
}

/**
 * Determine confidence level for predictions
 */
function determineConfidenceLevel(expenseCount, daysElapsed) {
    if (expenseCount < 3 || daysElapsed < 2) {
        return 'low';
    }
    if (expenseCount < 10 || daysElapsed < 5) {
        return 'medium';
    }
    return 'high';
}

/**
 * Get confidence percentage (0-100)
 */
function getConfidencePercent(expenseCount, daysElapsed) {
    // Max confidence at 15 days and 20+ expenses
    const daysFactor = Math.min(daysElapsed / 15, 1) * 50;
    const expensesFactor = Math.min(expenseCount / 20, 1) * 50;
    return Math.round(daysFactor + expensesFactor);
}

/**
 * Compute "Today's Context" insights
 */
function computeTodayContext(profile, expenses, derived) {
    const insights = [];
    const today = new Date();
    const todayStr = formatDate(today);
    const dayOfWeek = today.getDay();

    // Get today's expenses
    const todayExpenses = expenses.filter(exp => exp.date === todayStr);
    const todayTotal = todayExpenses.reduce((sum, exp) => sum + exp.cost, 0);

    // Get 7-day average
    const avg7d = derived.burnRate7d;

    // Compare today vs 7-day average
    if (todayTotal > 0 && avg7d > 0) {
        const percentDiff = Math.round(((todayTotal - avg7d) / avg7d) * 100);
        if (percentDiff > 20) {
            insights.push({
                text: `Today is ${percentDiff}% higher than your 7-day average`,
                type: 'warning'
            });
        } else if (percentDiff < -20) {
            insights.push({
                text: `Today is ${Math.abs(percentDiff)}% lower than your 7-day average`,
                type: 'good'
            });
        }
    }

    // Check meal type dominance
    const mealCosts = {};
    todayExpenses.forEach(exp => {
        mealCosts[exp.mealType] = (mealCosts[exp.mealType] || 0) + exp.cost;
    });
    const topMeal = Object.entries(mealCosts).sort((a, b) => b[1] - a[1])[0];
    if (topMeal && topMeal[1] > todayTotal * 0.5) {
        const mealNames = { breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner' };
        insights.push({
            text: `${mealNames[topMeal[0]] || topMeal[0]} accounts for ${Math.round(topMeal[1] / todayTotal * 100)}% of today's spend`,
            type: 'info'
        });
    }

    // Check item type impact (chicken vs veg)
    const chickenCost = todayExpenses.filter(e => e.itemType === 'chicken').reduce((s, e) => s + e.cost, 0);
    const vegCost = todayExpenses.filter(e => e.itemType === 'veg').reduce((s, e) => s + e.cost, 0);
    if (chickenCost > vegCost + 100) {
        insights.push({
            text: `Chicken items cost ₹${chickenCost - vegCost} more than veg alternatives`,
            type: 'info'
        });
    }

    // Day-of-week pattern (only if we have enough data)
    const sameDayExpenses = expenses.filter(exp => {
        const expDate = new Date(exp.date);
        return expDate.getDay() === dayOfWeek && exp.date !== todayStr;
    });
    if (sameDayExpenses.length >= 2) {
        const sameDayAvg = sameDayExpenses.reduce((s, e) => s + e.cost, 0) / (sameDayExpenses.length / 3); // Rough avg per day
        const dayNames = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
        if (dayOfWeek === 5 || dayOfWeek === 6) { // Friday or Saturday
            insights.push({
                text: `${dayNames[dayOfWeek]} are typically your highest-spend days`,
                type: 'warning'
            });
        }
    }

    return insights.slice(0, 3); // Max 3 insights
}

/**
 * Compute 3-day forecast
 */
function computeForecast(profile, expenses, derived) {
    const avgBurn = derived.burnRate7d > 0 ? derived.burnRate7d : derived.targetBurnRate;
    const forecasts = [];

    for (let i = 1; i <= 3; i++) {
        const futureRemaining = derived.remainingCredits - (avgBurn * i);
        const futureRemainingDays = derived.remainingDays - i;

        let safeSpend = futureRemainingDays > 0 ? Math.round(futureRemaining / futureRemainingDays) : 0;
        safeSpend = Math.max(0, safeSpend);

        // Determine risk level
        let risk = 'safe';
        let riskLabel = 'Low risk';

        if (futureRemaining <= 0) {
            risk = 'danger';
            riskLabel = 'Critical';
        } else if (safeSpend < derived.targetBurnRate * 0.7) {
            risk = 'danger';
            riskLabel = 'High risk';
        } else if (safeSpend < derived.targetBurnRate * 0.9) {
            risk = 'watch';
            riskLabel = 'Watch';
        }

        forecasts.push({
            day: i,
            safeSpend,
            risk,
            riskLabel
        });
    }

    return forecasts;
}

/**
 * Compute what changed since yesterday
 */
function computeYesterdayDelta(profile, expenses, derived) {
    const deltas = [];

    // Get yesterday's date
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = formatDate(yesterday);

    // Calculate yesterday's derived data (simulate)
    const yesterdayExpenses = expenses.filter(exp => exp.date <= yesterdayStr);
    if (yesterdayExpenses.length < 3) return deltas;

    const yesterdayDerived = computeDerivedData(profile, yesterdayExpenses, yesterday);

    // Compare burn rates
    const burnDelta = Math.round(derived.burnRateOverall - yesterdayDerived.burnRateOverall);
    if (Math.abs(burnDelta) >= 10) {
        deltas.push({
            text: `Burn rate ${burnDelta > 0 ? 'increased' : 'decreased'} by ₹${Math.abs(burnDelta)}/day`,
            type: burnDelta > 0 ? 'warning' : 'good'
        });
    }

    // Compare safe limits
    const safeDelta = Math.round(derived.dailySafeLimit - yesterdayDerived.dailySafeLimit);
    if (Math.abs(safeDelta) >= 10) {
        deltas.push({
            text: `Safe limit ${safeDelta > 0 ? 'increased' : 'reduced'} by ₹${Math.abs(safeDelta)}`,
            type: safeDelta > 0 ? 'good' : 'warning'
        });
    }

    // Check for spending spikes by category today
    const todayExpenses = expenses.filter(exp => exp.date === derived.today);
    const snackSpend = todayExpenses.filter(e => e.mealType === 'snacks').reduce((s, e) => s + e.cost, 0);
    if (snackSpend > derived.dailySafeLimit * 0.3) {
        deltas.push({
            text: 'Snack spending spiked today',
            type: 'warning'
        });
    }

    return deltas.slice(0, 3);
}

/**
 * Calculate spending personality
 */
function calculatePersonality(profile, expenses, derived) {
    if (expenses.length < 5) return null;

    // Calculate category percentages
    const categoryTotals = {};
    expenses.forEach(exp => {
        categoryTotals[exp.itemType] = (categoryTotals[exp.itemType] || 0) + exp.cost;
    });

    const proteinPercent = ((categoryTotals.chicken || 0) + (categoryTotals.paneer || 0)) / derived.totalSpent * 100;
    const snackTotal = expenses.filter(e => e.mealType === 'snacks').reduce((s, e) => s + e.cost, 0);
    const snackPercent = (snackTotal / derived.totalSpent) * 100;

    // Weekend vs weekday analysis
    let weekendSpend = 0, weekdaySpend = 0, weekendDays = 0, weekdayDays = 0;
    const daySpends = {};
    expenses.forEach(exp => {
        const d = new Date(exp.date);
        if (!daySpends[exp.date]) daySpends[exp.date] = { total: 0, isWeekend: d.getDay() === 0 || d.getDay() === 6 };
        daySpends[exp.date].total += exp.cost;
    });
    Object.values(daySpends).forEach(day => {
        if (day.isWeekend) { weekendSpend += day.total; weekendDays++; }
        else { weekdaySpend += day.total; weekdayDays++; }
    });
    const weekendAvg = weekendDays > 0 ? weekendSpend / weekendDays : 0;
    const weekdayAvg = weekdayDays > 0 ? weekdaySpend / weekdayDays : 0;

    // Variance calculation
    const dailySpends = Object.values(daySpends).map(d => d.total);
    const avgSpend = derived.burnRateOverall;
    const variance = dailySpends.reduce((sum, s) => sum + Math.pow(s - avgSpend, 2), 0) / dailySpends.length;
    const stdDev = Math.sqrt(variance);
    const isConsistent = stdDev < avgSpend * 0.3;

    // Determine personality
    if (weekendAvg > weekdayAvg * 1.3 && weekendDays >= 2) {
        return {
            label: 'Weekend Spender',
            desc: 'You tend to spend more on weekends. Consider weekend boost mode!'
        };
    }

    if (snackPercent > 15) {
        return {
            label: 'Snack Lover',
            desc: 'Snacks and beverages make up a significant portion of your spending.'
        };
    }

    if (proteinPercent > 40) {
        return {
            label: 'Protein Focused',
            desc: 'You prefer chicken and paneer dishes. They cost more but you get your protein!'
        };
    }

    if (isConsistent && derived.creditsUsedRatio < derived.timeElapsedRatio) {
        return {
            label: 'Conservative Eater',
            desc: 'You spend consistently and stay under budget. Great discipline!'
        };
    }

    return {
        label: 'Balanced Spender',
        desc: 'Your spending patterns are well-distributed across categories and days.'
    };
}

/**
 * Generate personal spending rules/insights
 */
function generatePersonalRules(profile, expenses, derived) {
    const rules = [];
    if (expenses.length < 7) return rules;

    // Analyze by time/meal
    const mealCosts = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0, other: 0 };
    const mealCounts = { breakfast: 0, lunch: 0, snacks: 0, dinner: 0, other: 0 };

    expenses.forEach(exp => {
        mealCosts[exp.mealType] = (mealCosts[exp.mealType] || 0) + exp.cost;
        mealCounts[exp.mealType] = (mealCounts[exp.mealType] || 0) + 1;
    });

    // Find most expensive meal type
    const avgMealCosts = Object.entries(mealCosts).map(([meal, cost]) => ({
        meal,
        avg: mealCounts[meal] > 0 ? cost / mealCounts[meal] : 0
    })).filter(m => m.avg > 0);

    avgMealCosts.sort((a, b) => b.avg - a.avg);
    if (avgMealCosts.length > 0 && avgMealCosts[0].avg > derived.targetBurnRate * 0.4) {
        const mealNames = { breakfast: 'breakfasts', lunch: 'lunches', snacks: 'snacks', dinner: 'dinners' };
        rules.push(`Your ${mealNames[avgMealCosts[0].meal] || avgMealCosts[0].meal} average ₹${Math.round(avgMealCosts[0].avg)} each`);
    }

    // Check chicken impact
    const chickenExpenses = expenses.filter(e => e.itemType === 'chicken');
    if (chickenExpenses.length >= 3) {
        const chickenTotal = chickenExpenses.reduce((s, e) => s + e.cost, 0);
        const chickenPercent = Math.round((chickenTotal / derived.totalSpent) * 100);
        if (chickenPercent > 25) {
            rules.push(`Chicken dishes cause ${chickenPercent}% of your total spending`);
        }
    }

    // Day of week analysis
    const dayTotals = [0, 0, 0, 0, 0, 0, 0];
    const dayCounts = [0, 0, 0, 0, 0, 0, 0];
    expenses.forEach(exp => {
        const d = new Date(exp.date).getDay();
        dayTotals[d] += exp.cost;
        dayCounts[d]++;
    });

    const dayAvgs = dayTotals.map((t, i) => dayCounts[i] > 0 ? t / dayCounts[i] : 0);
    const maxDayIdx = dayAvgs.indexOf(Math.max(...dayAvgs.filter(a => a > 0)));
    const dayNames = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

    if (dayAvgs[maxDayIdx] > derived.burnRateOverall * 1.2) {
        rules.push(`${dayNames[maxDayIdx]} are your riskiest spending days`);
    }

    return rules.slice(0, 3);
}

/**
 * Generate end-of-month narrative
 */
function generateMonthNarrative(profile, expenses, derived) {
    if (derived.daysElapsed < 20) return null;

    const narrative = [];

    // Opening based on spending pattern
    const firstHalfExpenses = expenses.filter(exp => {
        const expDate = new Date(exp.date);
        const startDate = new Date(profile.startDate);
        const dayNum = Math.floor((expDate - startDate) / (1000 * 60 * 60 * 24)) + 1;
        return dayNum <= profile.monthDays / 2;
    });
    const firstHalfTotal = firstHalfExpenses.reduce((s, e) => s + e.cost, 0);
    const secondHalfTotal = derived.totalSpent - firstHalfTotal;

    if (firstHalfTotal < secondHalfTotal * 0.8) {
        narrative.push('You started the month conservatively, then spending accelerated in the second half.');
    } else if (firstHalfTotal > secondHalfTotal * 1.2) {
        narrative.push('You spent heavily early on but have been more disciplined recently.');
    } else {
        narrative.push('Your spending has been fairly consistent throughout the month.');
    }

    // Category insight
    const categoryTotals = {};
    expenses.forEach(exp => {
        categoryTotals[exp.itemType] = (categoryTotals[exp.itemType] || 0) + exp.cost;
    });
    const topCategory = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1])[0];
    if (topCategory) {
        const catNames = { veg: 'vegetarian dishes', chicken: 'chicken items', paneer: 'paneer dishes', dessert: 'desserts', snacks: 'snacks' };
        narrative.push(`${catNames[topCategory[0]] || topCategory[0]} dominated your spending this month.`);
    }

    // Projection
    if (derived.surplusOrDeficit > 0) {
        narrative.push(`If you maintain current discipline, you'll finish with ~₹${Math.round(derived.surplusOrDeficit)} surplus.`);
    } else if (derived.surplusOrDeficit < -200) {
        narrative.push(`At current pace, you may need an extra ₹${Math.abs(Math.round(derived.surplusOrDeficit))} to finish the month.`);
    }

    return narrative.join(' ');
}

/**
 * Simulate spending impact on exhaustion
 */
function simulateSpend(profile, expenses, derived, amount) {
    // Add hypothetical expense for tomorrow
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    const newRemaining = derived.remainingCredits - amount;
    const newRemainingDays = derived.remainingDays - 1;

    if (newRemainingDays <= 0) {
        return {
            exhaustionDate: formatDateDisplay(formatDate(tomorrow)),
            risk: 'danger'
        };
    }

    const newBurnRate = (derived.totalSpent + amount) / (derived.daysElapsed + 1);
    const daysUntilExhaustion = newRemaining > 0 ? Math.ceil(newRemaining / newBurnRate) : 0;

    const exhaustionDate = new Date(tomorrow);
    exhaustionDate.setDate(exhaustionDate.getDate() + daysUntilExhaustion);

    // Determine new risk level
    let risk = 'safe';
    if (daysUntilExhaustion < newRemainingDays - 3) {
        risk = 'danger';
    } else if (daysUntilExhaustion < newRemainingDays) {
        risk = 'watch';
    }

    return {
        exhaustionDate: formatDateDisplay(formatDate(exhaustionDate)),
        risk
    };
}

// ==========================================
// ADVICE ENGINE
// ==========================================

const adviceRules = [
    {
        id: 'on_track',
        when: (profile, derived, expenses) =>
            derived.riskLevel === 'safe' && expenses.length >= 3,
        message: (profile, derived) =>
            `You're on track! Maintain your current spending pattern to finish the month with ~₹${Math.abs(Math.round(derived.surplusOrDeficit))} ${derived.surplusOrDeficit >= 0 ? 'surplus' : 'to spare'}.`,
        severity: 'low',
        category: 'positive',
        title: 'Great Progress'
    },
    {
        id: 'overspending_early',
        when: (profile, derived, expenses) =>
            derived.daysElapsed <= profile.monthDays / 2 &&
            derived.creditsUsedRatio > derived.timeElapsedRatio + 0.1,
        message: (profile, derived) =>
            `You've used ${Math.round(derived.creditsUsedRatio * 100)}% of credits in ${Math.round(derived.timeElapsedRatio * 100)}% of the month. Consider reducing spending for the next ${Math.max(3, Math.round(derived.remainingDays / 3))} days.`,
        severity: 'high',
        category: 'spend_control',
        title: 'Early Overspending'
    },
    {
        id: 'exhaustion_warning',
        when: (profile, derived, expenses) =>
            derived.daysUntilExhaustion !== Infinity &&
            derived.daysUntilExhaustion < derived.remainingDays,
        message: (profile, derived) => {
            const shortfall = derived.remainingDays - derived.daysUntilExhaustion;
            return `At current rate, credits will finish ${shortfall} day(s) before month end. You'll need to reduce daily spending to ₹${Math.round(derived.remainingCredits / derived.remainingDays)} to last the full month.`;
        },
        severity: 'high',
        category: 'prediction',
        title: 'Credit Exhaustion Alert'
    },
    {
        id: 'frequent_chicken',
        when: (profile, derived, expenses) => {
            const chickenCount = expenses.filter(e => e.itemType === 'chicken').length;
            return chickenCount >= 5;
        },
        message: (profile, derived, expenses) => {
            const chickenCount = expenses.filter(e => e.itemType === 'chicken').length;
            const chickenCost = expenses.filter(e => e.itemType === 'chicken').reduce((s, e) => s + e.cost, 0);
            return `You've had chicken ${chickenCount} times (₹${chickenCost} total). Swapping some for paneer or veg items could save ₹${Math.round(chickenCost * 0.3)}.`;
        },
        severity: 'medium',
        category: 'category_mix',
        title: 'Chicken Frequency'
    },
    {
        id: 'dessert_spending',
        when: (profile, derived, expenses) => {
            const dessertTotal = expenses.filter(e => e.itemType === 'dessert').reduce((s, e) => s + e.cost, 0);
            return dessertTotal > profile.monthlyCredits * 0.1;
        },
        message: (profile, derived, expenses) => {
            const dessertTotal = expenses.filter(e => e.itemType === 'dessert').reduce((s, e) => s + e.cost, 0);
            return `Desserts account for ₹${dessertTotal} (${Math.round(dessertTotal / profile.monthlyCredits * 100)}% of budget). Consider limiting to weekends to save credits.`;
        },
        severity: 'medium',
        category: 'luxury',
        title: 'Dessert Alert'
    },
    {
        id: 'daily_limit_exceeded',
        when: (profile, derived, expenses) =>
            derived.todaySpend > derived.dailySafeLimit && derived.dailySafeLimit > 0,
        message: (profile, derived) =>
            `You’ve spent ${formatCurrency(derived.todaySpend)} today, above your ${formatCurrency(derived.dailySafeLimit)} limit. A lower-cost meal can help you stay closer to your plan.`,
        severity: 'high',
        category: 'daily',
        title: 'Over today’s limit'
    },
    {
        id: 'weekend_boost_suggestion',
        when: (profile, derived, expenses) => {
            const today = new Date();
            const isWeekday = today.getDay() >= 1 && today.getDay() <= 5;
            return !profile.preferences.weekendBoost &&
                isWeekday &&
                derived.todaySpend < derived.dailySafeLimit * 0.8;
        },
        message: () =>
            'Tip: Enable "Weekend Boost" in preferences to save credits on weekdays and enjoy more on weekends.',
        severity: 'low',
        category: 'tip',
        title: 'Weekend Boost'
    },
    {
        id: 'surplus_projection',
        when: (profile, derived, expenses) =>
            derived.surplusOrDeficit > profile.monthlyCredits * 0.1 && expenses.length >= 5,
        message: (profile, derived) =>
            `Great news! At current pace, you'll finish with ~₹${Math.round(derived.surplusOrDeficit)} surplus. You can afford a bit more flexibility.`,
        severity: 'low',
        category: 'positive',
        title: 'Surplus Projected'
    },
    {
        id: 'queue_risk',
        when: (profile, derived, expenses) =>
            derived.riskLevel === 'danger' && derived.remainingCredits < 500,
        message: (profile, derived) =>
            `Credits are critically low (₹${derived.remainingCredits}). You may need to use cash and face longer queues for the remaining ${derived.remainingDays} days.`,
        severity: 'high',
        category: 'warning',
        title: 'Queue Risk'
    }
];

/**
 * Generate advice based on current state
 */
function generateAdvice(profile, derived, expenses) {
    const triggeredRules = adviceRules
        .filter(rule => rule.when(profile, derived, expenses))
        .map(rule => ({
            id: rule.id,
            title: rule.title,
            message: rule.message(profile, derived, expenses),
            severity: rule.severity,
            category: rule.category
        }));

    // Sort by severity (high -> medium -> low)
    const severityOrder = { high: 0, medium: 1, low: 2 };
    triggeredRules.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

    // Limit to top 5 advice items
    return triggeredRules.slice(0, 5);
}

// ==========================================
// LOCAL STORAGE MANAGEMENT
// ==========================================

/**
 * Load app state from localStorage
 */
function loadState() {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
            const state = JSON.parse(stored);
            // Migration logic for future versions
            return migrateState(state);
        }
    } catch (error) {
        console.error('Error loading state:', error);
        showToast('Could not load saved data. Starting fresh.', 'warning');
    }
    return null;
}

/**
 * Save app state to localStorage
 */
function saveState(state) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        return true;
    } catch (error) {
        console.error('Error saving state:', error);
        showToast('Could not save data. You may be in private browsing mode.', 'warning');
        return false;
    }
}

/**
 * Migrate state from older versions
 */
function migrateState(state) {
    const profile = state?.profile;
    const expenses = state?.expenses;
    if (!profile || !Array.isArray(expenses) ||
        !Number.isFinite(profile.monthlyCredits) || profile.monthlyCredits <= 0 ||
        !Number.isInteger(profile.monthDays) || profile.monthDays < 1 || profile.monthDays > 31 ||
        !isCalendarDate(profile.startDate)) return null;

    const ids = new Set();
    for (const expense of expenses) {
        if (!expense || typeof expense.id !== 'string' || !expense.id || ids.has(expense.id) ||
            !isCalendarDate(expense.date) || !Number.isFinite(expense.cost) || expense.cost <= 0 ||
            !Number.isInteger(expense.quantity) || expense.quantity < 1) return null;
        ids.add(expense.id);
    }

    const defaults = createDefaultProfile();
    const preferences = profile.preferences;
    const warning = preferences?.notificationThresholds?.warning;
    const danger = preferences?.notificationThresholds?.danger;
    return {
        profile: {
            ...defaults,
            ...profile,
            userName: typeof profile.userName === 'string' ? profile.userName : '',
            preferences: {
                riskTolerance: ['low', 'medium', 'high'].includes(preferences?.riskTolerance) ? preferences.riskTolerance : 'medium',
                weekendBoost: preferences?.weekendBoost === true,
                examMode: preferences?.examMode === true,
                vegetarian: preferences?.vegetarian === true,
                maxSpendPerDay: Number.isFinite(preferences?.maxSpendPerDay) && preferences.maxSpendPerDay > 0
                    ? preferences.maxSpendPerDay : null,
                notificationThresholds: {
                    warning: Number.isFinite(warning) && warning > 0 && warning < 1 ? warning : defaults.preferences.notificationThresholds.warning,
                    danger: Number.isFinite(danger) && danger > 0 && danger <= 1 ? danger : defaults.preferences.notificationThresholds.danger
                }
            }
        },
        expenses: expenses.map(expense => ({
            ...expense,
            mealType: ['breakfast', 'lunch', 'snacks', 'dinner', 'other'].includes(expense.mealType) ? expense.mealType : 'other',
            itemType: Object.hasOwn(ITEM_PRICES, expense.itemType) ? expense.itemType : 'other',
            notes: typeof expense.notes === 'string' ? expense.notes : null
        }))
    };
}

/**
 * Export state as JSON file
 */
function exportState(state) {
    const dataStr = JSON.stringify(state, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = `unmessify_backup_${formatDate(new Date())}.json`;
    link.click();

    URL.revokeObjectURL(url);
    showToast('Data exported successfully!', 'success');
}

/**
 * Import state from JSON file
 */
function importState(file, callback) {
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const state = migrateState(JSON.parse(e.target.result));
            if (state) callback(state);
            else showToast('Invalid backup file. Choose an Unmessify export.', 'error');
        } catch (error) {
            console.error('Import error:', error);
            showToast('Invalid backup file. Choose an Unmessify export.', 'error');
        }
    };
    reader.onerror = () => showToast('Could not read the backup file.', 'error');
    reader.readAsText(file);
}

// ==========================================
// UTILITY FUNCTIONS
// ==========================================

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

function formatDate(date) {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function addDays(date, days) {
    return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function isCalendarDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) && addDays(value, 0) === value;
}

function dayDifference(later, earlier) {
    return (Date.parse(later) - Date.parse(earlier)) / DAY_MS;
}

function formatDateDisplay(dateStr) {
    const date = new Date(`${dateStr}T12:00:00`);
    const options = { month: 'short', day: 'numeric' };
    return date.toLocaleDateString('en-IN', options);
}

function formatCycleRange(startDate, endDate) {
    const dates = new Intl.DateTimeFormat('en-IN', {
        day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
    });
    const start = new Date(startDate);
    const end = new Date(endDate);
    return dates.formatRange
        ? dates.formatRange(start, end)
        : `${dates.format(start)} – ${dates.format(end)}`;
}

function formatCurrency(amount) {
    const rounded = Math.round(amount * 100) / 100;
    return `₹${rounded.toLocaleString('en-IN', {
        minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
        maximumFractionDigits: 2
    })}`;
}

// ==========================================
// UI FUNCTIONS
// ==========================================

function showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
        <span class="toast-message"></span>
        <button class="toast-close" type="button" aria-label="Dismiss notification">×</button>
    `;

    toast.querySelector('.toast-message').textContent = message;
    toast.querySelector('.toast-close').onclick = () => toast.remove();
    container.replaceChildren(toast);

    // Auto-remove after 4 seconds
    setTimeout(() => {
        if (toast.parentElement) {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
        }
    }, 4000);
}

function showConfirmModal(title, message, confirmLabel, onConfirm) {
    const modal = document.getElementById('confirmModal');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;

    const confirmBtn = document.getElementById('confirmOk');
    const cancelBtn = document.getElementById('confirmCancel');
    confirmBtn.textContent = confirmLabel;
    confirmBtn.onclick = () => {
        modal.close();
        onConfirm();
    };
    cancelBtn.onclick = () => modal.close();
    modal.addEventListener('close', () => {
        confirmBtn.onclick = null;
        cancelBtn.onclick = null;
    }, { once: true });
    modal.showModal();
}

// ==========================================
// MAIN APPLICATION CLASS
// ==========================================

class UnmessifyApp {
    constructor() {
        this.profile = null;
        this.expenses = [];
        this.derived = null;
        this.setupDestination = '#overview';

        this.init();
    }

    init() {
        // Load saved state
        const state = loadState();
        if (state) {
            this.profile = state.profile;
            this.expenses = state.expenses || [];
        }

        // Set up event listeners
        this.setupEventListeners();

        // Initial render
        this.render();
        if (!this.profile && this.isWorkspaceRoute()) this.openSetup(undefined, location.hash);
    }

    setupEventListeners() {
        const setupDialog = document.getElementById('authScreen');
        document.getElementById('quickSetupForm').addEventListener('submit', (event) => {
            event.preventDefault();
            this.handleQuickSetup(event.target);
        });
        document.getElementById('closeSetupButton').addEventListener('click', () => setupDialog.close());
        document.querySelectorAll('[data-open-workspace]').forEach(link => {
            link.addEventListener('click', event => {
                if (this.profile || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                this.openSetup(undefined, link.hash);
            });
        });
        document.getElementById('usePlanButton').addEventListener('click', () => {
            const credits = document.querySelector('[data-plan][aria-pressed="true"]').dataset.plan;
            if (!this.profile) {
                this.openSetup(credits);
                return;
            }

            history.pushState(null, '', '#settings');
            this.render(true);
            const creditField = document.getElementById('monthlyCredits');
            creditField.value = credits;
            this.updateCyclePreview();
            creditField.focus();
        });

        window.addEventListener('hashchange', () => {
            const wasInWorkspace = !document.getElementById('workspace').classList.contains('hidden');
            if (this.profile && this.isWorkspaceRoute()) {
                if (wasInWorkspace) {
                    this.showView(true);
                    this.renderCharts();
                } else {
                    this.render(true);
                }
                return;
            }

            if (wasInWorkspace) {
                this.render();
                if (location.hash === '#home') document.getElementById('landingTitle').focus({ preventScroll: true });
                const section = document.getElementById(location.hash.slice(1));
                if (section?.closest('#landingPage') && location.hash !== '#home') section.scrollIntoView();
                else window.scrollTo(0, 0);
            }
            if (!this.profile && this.isWorkspaceRoute()) this.openSetup(undefined, location.hash);
        });

        const expenseDialog = document.getElementById('expenseDialog');
        document.querySelectorAll('[data-log-expense]').forEach(button => {
            button.addEventListener('click', () => this.openExpenseForm());
        });
        document.getElementById('repeatExpenseButton').addEventListener('click', () => {
            this.openExpenseForm(this.editingExpense, true);
        });
        document.getElementById('closeExpenseButton').addEventListener('click', () => expenseDialog.close());
        document.getElementById('expensesList').addEventListener('click', (event) => {
            const button = event.target.closest('button[data-expense-action]');
            if (!button) return;

            const expense = this.expenses.find(exp => exp.id === button.closest('li').dataset.expenseId);
            if (!expense) return;
            if (button.dataset.expenseAction === 'edit') this.openExpenseForm(expense);
            else this.deleteExpense(expense.id);
        });

        const expenseSearch = document.getElementById('expenseSearch');
        const mealFilters = document.getElementById('mealFilters');
        const expenseDates = document.getElementById('expenseDates');
        document.getElementById('findExpenseButton').addEventListener('click', () => {
            if (location.hash !== '#expenses') {
                history.pushState(null, '', '#expenses');
                this.showView(true);
            }
            (this.expenses.length ? expenseSearch : document.querySelector('#expensesEmpty button')).focus();
        });
        document.getElementById('printViewButton').addEventListener('click', () => window.print());
        const selectMeal = (button) => {
            mealFilters.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
            button.setAttribute('aria-pressed', 'true');
            this.renderHistory(true);
        };
        const clearFilters = () => {
            expenseSearch.value = '';
            expenseDates.value = 'all';
            selectMeal(mealFilters.querySelector('[data-meal-filter=""]'));
        };
        expenseSearch.addEventListener('input', () => this.renderHistory(true));
        expenseDates.addEventListener('change', () => this.renderHistory(true));
        mealFilters.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-meal-filter]');
            if (button) selectMeal(button);
        });
        document.getElementById('clearExpenseFilters').addEventListener('click', () => {
            clearFilters();
            expenseSearch.focus();
        });

        // Setup form
        document.getElementById('setupForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleSetupSubmit(e.target);
        });
        document.getElementById('setupForm').addEventListener('input', () => this.updateCyclePreview());

        // Expense form
        document.getElementById('expenseForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleExpenseSubmit(e.target);
        });

        // Set default date for expense
        document.getElementById('expenseDate').value = formatDate(new Date());

        // Preferences form
        document.getElementById('preferencesForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.handlePreferencesSubmit(e.target);
        });

        // Update safe limit preview when preferences change
        ['riskTolerance', 'maxSpendPerDay', 'weekendBoost', 'examMode'].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('change', () => this.updateSafeLimitPreview());
            }
        });

        const simulationButtons = document.querySelectorAll('.sim-btn');
        simulationButtons.forEach(button => {
            button.addEventListener('click', () => {
                const selected = button.getAttribute('aria-pressed') === 'true';
                simulationButtons.forEach(item => item.setAttribute('aria-pressed', 'false'));
                if (selected) {
                    document.getElementById('simulatorResult').classList.add('hidden');
                    return;
                }

                button.setAttribute('aria-pressed', 'true');
                this.handleSimulation(Number(button.dataset.amount));
            });
        });

        // Data management buttons
        document.getElementById('exportDataBtn').addEventListener('click', () => {
            if (this.profile) {
                exportState({ profile: this.profile, expenses: this.expenses });
            } else {
                showToast('No data to export. Set up your profile first.', 'warning');
            }
        });

        const importInput = document.getElementById('importDataInput');
        document.getElementById('importDataBtn').addEventListener('click', () => importInput.click());
        importInput.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                importState(e.target.files[0], (state) => {
                    showConfirmModal(
                        'Restore backup?',
                        'This replaces the credit plan and expenses saved on this device.',
                        'Restore backup',
                        () => {
                            if (!this.save(state.profile, state.expenses)) return;
                            clearFilters();
                            this.render();
                            showToast('Backup restored.');
                        }
                    );
                });
                importInput.value = '';
            }
        });

        document.getElementById('clearDataBtn').addEventListener('click', () => {
            showConfirmModal(
                'Clear All Data',
                'This will delete your profile and all expenses. This cannot be undone.',
                'Clear data',
                () => {
                    try {
                        localStorage.removeItem(STORAGE_KEY);
                    } catch {
                        showToast('Could not clear saved data.', 'error');
                        return;
                    }
                    this.profile = null;
                    this.expenses = [];
                    history.replaceState(null, '', location.pathname + location.search);
                    document.getElementById('quickSetupForm').reset();
                    document.getElementById('expenseForm').reset();
                    document.getElementById('expenseDate').value = formatDate(new Date());
                    clearFilters();
                    simulationButtons.forEach(item => item.setAttribute('aria-pressed', 'false'));
                    document.getElementById('simulatorResult').classList.add('hidden');
                    this.clearFormErrors();
                    this.render();
                    window.scrollTo(0, 0);
                    this.openSetup();
                    showToast('All data cleared.', 'success');
                }
            );
        });

    }

    openSetup(credits, destination = '#overview') {
        this.setupDestination = destination;
        if (credits !== undefined) document.getElementById('quickCredits').value = credits;
        document.getElementById('setupSaveError').textContent = '';
        const dialog = document.getElementById('authScreen');
        if (!dialog.open) dialog.showModal();
        document.getElementById('userName').focus();
    }

    handleQuickSetup(form) {
        const formData = new FormData(form);
        const today = new Date();
        const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();

        const profile = {
            userType: 'hostel_student',
            userName: formData.get('userName').trim(),
            monthlyCredits: parseFloat(document.getElementById('quickCredits').value) || 6000,
            monthDays: daysInMonth,
            startDate: formatDate(startOfMonth),
            preferences: {
                riskTolerance: 'medium',
                weekendBoost: false,
                examMode: false,
                maxSpendPerDay: null,
                vegetarian: formData.get('quickVeg') === 'true',
                notificationThresholds: {
                    warning: 0.7,
                    danger: 0.9
                }
            }
        };

        if (!this.save(profile)) {
            document.getElementById('setupSaveError').textContent = 'Could not save your plan in this browser. Your entries are still here.';
            return;
        }
        document.getElementById('authScreen').close();
        if (location.hash !== this.setupDestination) history.pushState(null, '', this.setupDestination);
        this.render(true);
        showToast('Your credit plan is ready.');
    }

    handleSimulation(amount) {
        if (!this.profile || !this.derived) return;

        const result = simulateSpend(this.profile, this.expenses, this.derived, amount);

        document.getElementById('simAmount').textContent = `₹${amount}`;
        document.getElementById('simExhaustion').textContent = `Exhaustion shifts to ${result.exhaustionDate}`;

        const riskLabels = { safe: 'Low', watch: 'Elevated', danger: 'High' };
        document.getElementById('simRiskLevel').textContent = riskLabels[result.risk];
        document.getElementById('simRiskLevel').className = `sim-risk-${result.risk}`;

        document.getElementById('simulatorResult').classList.remove('hidden');
    }

    showView(focusHeading = false) {
        const panels = document.querySelectorAll('.workspace-view');
        const requested = location.hash.slice(1);
        const active = Array.from(panels).find(panel => panel.id === requested) || panels[0];

        panels.forEach(panel => panel.classList.toggle('hidden', panel !== active));
        document.querySelectorAll('[data-view]').forEach(link => {
            if (link.dataset.view === active.id) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        });

        if (focusHeading) {
            window.scrollTo(0, 0);
            active.querySelector('h1').focus({ preventScroll: true });
        }
    }

    handleSetupSubmit(form) {
        const formData = new FormData(form);

        // Validate
        const errors = this.validateSetupForm(formData);
        if (Object.keys(errors).length > 0) {
            this.showFormErrors(errors);
            return;
        }

        // Clear any previous errors
        this.clearFormErrors();

        // Update the plan while keeping the rest of the profile.
        const profile = {
            ...this.profile,
            userType: formData.get('userType'),
            monthlyCredits: parseFloat(formData.get('monthlyCredits')),
            monthDays: parseInt(formData.get('monthDays')),
            startDate: formData.get('startDate'),
            preferences: { ...this.profile.preferences, vegetarian: formData.get('vegetarian') === 'true' }
        };

        if (!this.save(profile)) return;
        this.render();
        showToast('Credit plan saved.');
    }

    validateSetupForm(formData) {
        const errors = {};

        const credits = parseFloat(formData.get('monthlyCredits'));
        if (isNaN(credits) || credits < 3000 || credits > 10000) {
            errors.monthlyCredits = 'Credits must be between ₹3,000 and ₹10,000';
        }

        const days = parseInt(formData.get('monthDays'));
        if (isNaN(days) || days < 28 || days > 31) {
            errors.monthDays = 'Days must be between 28 and 31';
        }

        const startDate = formData.get('startDate');
        if (!startDate) {
            errors.startDate = 'Start date is required';
        }

        return errors;
    }

    openExpenseForm(expense = null, repeat = false) {
        const form = document.getElementById('expenseForm');
        const dialog = document.getElementById('expenseDialog');
        if (!dialog.open) {
            this.expenseOrigin = document.activeElement;
            this.expenseOriginId = expense?.id;
        }
        this.editingExpense = repeat ? null : expense;
        this.clearFormErrors();
        form.reset();

        form.elements.date.value = this.editingExpense?.date ?? formatDate(new Date());
        if (expense) {
            for (const name of ['mealType', 'itemType', 'quantity', 'cost', 'notes']) {
                form.elements[name].value = expense[name] ?? '';
            }
        }

        document.getElementById('expenseTitle').textContent = this.editingExpense ? 'Edit expense' : 'Log an expense';
        document.getElementById('saveExpenseButton').textContent = this.editingExpense ? 'Save changes' : 'Save expense';
        document.getElementById('repeatExpenseButton').classList.toggle('hidden', !this.editingExpense);
        if (!dialog.open) dialog.showModal();
        form.elements.cost.focus();
    }

    handleExpenseSubmit(form) {
        if (!this.profile) return;

        const formData = new FormData(form);
        const errors = this.validateExpenseForm(formData);
        if (Object.keys(errors).length > 0) {
            this.showFormErrors(errors);
            return;
        }

        this.clearFormErrors();
        const editing = this.editingExpense;
        const expense = createExpenseEntry({
            ...Object.fromEntries(formData),
            id: editing?.id,
            notes: formData.get('notes').trim()
        });
        const expenses = editing
            ? this.expenses.map(entry => entry.id === editing.id ? { ...entry, ...expense } : entry)
            : [...this.expenses, expense];

        if (!this.save(this.profile, expenses)) {
            document.getElementById('expenseSaveError').textContent = 'Could not save this expense. Your changes are still here.';
            return;
        }

        this.render();
        document.getElementById('expenseDialog').close();
        const editButton = this.expenseOriginId && [...document.querySelectorAll('#expensesList .expense-edit')]
            .find(button => button.closest('li').dataset.expenseId === this.expenseOriginId && button.getClientRects().length);
        const origin = this.expenseOrigin?.getClientRects().length ? this.expenseOrigin : null;
        (editButton || origin || document.getElementById('logExpenseButton')).focus();
        showToast(editing ? 'Expense updated.' : 'Expense logged.');
    }

    validateExpenseForm(formData) {
        const errors = {};
        const date = formData.get('date');
        const { startDate, monthDays } = this.profile;
        const endDate = addDays(startDate, monthDays - 1);
        const originalDate = this.editingExpense?.date;
        const editingOlderExpense = originalDate && originalDate < startDate;

        if (!date) {
            errors.expenseDate = 'Choose a date.';
        } else if (date > formatDate(new Date())) {
            errors.expenseDate = 'Date cannot be in the future.';
        } else if (date !== originalDate && ((!editingOlderExpense && date < startDate) || date > endDate)) {
            errors.expenseDate = 'Choose a date within your credit cycle.';
        }

        const cost = Number(formData.get('cost'));
        const costInput = document.getElementById('cost');
        if (costInput.validity.badInput || costInput.validity.stepMismatch || cost < 0.01 || cost > 2000) {
            errors.cost = 'Enter an amount from ₹0.01 to ₹2,000 with up to two decimal places.';
        }

        const quantity = Number(formData.get('quantity'));
        if (quantity !== this.editingExpense?.quantity && (!Number.isInteger(quantity) || quantity < 1 || quantity > 10)) {
            errors.quantity = 'Enter a whole number from 1 to 10.';
        }

        return errors;
    }

    handlePreferencesSubmit(form) {
        if (!this.profile) return;

        const formData = new FormData(form);
        const capInput = form.elements.maxSpendPerDay;
        const warning = Number(formData.get('warningThreshold'));
        const danger = Number(formData.get('dangerThreshold'));
        const errors = {};
        if (!capInput.validity.valid) errors.maxSpendPerDay = 'Enter a positive amount with up to two decimal places.';
        if (!Number.isInteger(warning) || warning < 50 || warning > 80) errors.warningThreshold = 'Choose 50 to 80 percent.';
        if (!Number.isInteger(danger) || danger < 80 || danger > 95 || danger <= warning) {
            errors.dangerThreshold = 'Choose 80 to 95 percent and set it above the warning threshold.';
        }
        if (Object.keys(errors).length) {
            this.showFormErrors(errors);
            return;
        }
        this.clearFormErrors();
        const preferences = {
            ...this.profile.preferences,
            riskTolerance: formData.get('riskTolerance'),
            weekendBoost: formData.get('weekendBoost') === 'on',
            examMode: formData.get('examMode') === 'on',
            maxSpendPerDay: formData.get('maxSpendPerDay') ? parseFloat(formData.get('maxSpendPerDay')) : null,
            notificationThresholds: {
                warning: warning / 100,
                danger: danger / 100
            }
        };

        if (!this.save({ ...this.profile, preferences })) return;
        this.render();
        showToast('Preferences saved.');
    }

    deleteExpense(id) {
        showConfirmModal(
            'Delete Expense',
            'Are you sure you want to delete this expense?',
            'Delete expense',
            () => {
                if (!this.save(this.profile, this.expenses.filter(exp => exp.id !== id))) return;
                this.render();
                const nextButton = document.querySelector('#expensesList .expense-edit');
                (nextButton || document.getElementById('expensesHeading')).focus();
                showToast('Expense deleted.');
            }
        );
    }

    showFormErrors(errors) {
        this.clearFormErrors();
        let firstInput;
        Object.entries(errors).forEach(([field, message]) => {
            const errorEl = document.getElementById(`${field}Error`);
            const inputEl = document.getElementById(field);
            if (errorEl) errorEl.textContent = message;
            if (inputEl) {
                inputEl.setAttribute('aria-invalid', 'true');
                if (errorEl) inputEl.setAttribute('aria-describedby', errorEl.id);
                firstInput ??= inputEl;
            }
        });
        firstInput?.focus();
    }

    clearFormErrors() {
        document.querySelectorAll('.form-error').forEach(el => el.textContent = '');
        document.querySelectorAll('[aria-invalid="true"]').forEach(el => {
            el.removeAttribute('aria-invalid');
            el.removeAttribute('aria-describedby');
        });
    }

    updateSafeLimitPreview() {
        if (!this.profile) return;

        const riskTolerance = document.getElementById('riskTolerance').value;
        const maxSpend = document.getElementById('maxSpendPerDay').value;
        const weekendBoost = document.getElementById('weekendBoost').checked;
        const examMode = document.getElementById('examMode').checked;

        // Temporarily update preferences and calculate
        const tempPrefs = {
            ...this.profile.preferences,
            riskTolerance,
            weekendBoost,
            examMode,
            maxSpendPerDay: maxSpend ? parseFloat(maxSpend) : null
        };

        const tempProfile = { ...this.profile, preferences: tempPrefs };
        const tempDerived = computeDerivedData(tempProfile, this.expenses);

        document.getElementById('safeLimitPreview').textContent = formatCurrency(tempDerived.dailySafeLimit);
    }

    save(profile = this.profile, expenses = this.expenses) {
        if (!saveState({ profile, expenses })) return false;
        this.profile = profile;
        this.expenses = expenses;
        return true;
    }

    isWorkspaceRoute() {
        return Boolean(document.getElementById(location.hash.slice(1))?.classList.contains('workspace-view'));
    }

    render(focusHeading = false) {
        const showWorkspace = Boolean(this.profile) && this.isWorkspaceRoute();
        document.getElementById('workspace').hidden = !showWorkspace;
        document.getElementById('landingPage').classList.toggle('hidden', showWorkspace);
        ['workspace', 'workspaceHeader', 'mainNav'].forEach(id => {
            document.getElementById(id).classList.toggle('hidden', !showWorkspace);
        });
        document.querySelectorAll('[data-start-label]').forEach(label => {
            label.textContent = this.profile ? 'Open workspace' : 'Get started';
        });
        if (!showWorkspace) return;

        this.showView(focusHeading);
        this.derived = computeDerivedData(this.profile, this.expenses);

        this.renderStatusStrip();
        this.renderMetrics();
        this.renderPredictions();
        this.renderSmartWidgets();
        this.renderAdvice();
        this.renderPersonalization();
        this.renderNewWidgets();
        this.renderHistory();
        this.populateSettingsForms();

        const activeSimulation = document.querySelector('.sim-btn[aria-pressed="true"]');
        if (activeSimulation) this.handleSimulation(Number(activeSimulation.dataset.amount));
        this.renderCharts();
    }

    renderCharts() {
        if (window.updateCharts && !document.getElementById('insights').classList.contains('hidden')) {
            window.updateCharts(this.profile, this.derived.cycleExpenses, this.derived);
        }
    }

    renderNewWidgets() {
        // Calculate savings streak
        this.renderSavingsStreak();
        this.renderQuickStats();
        this.renderMealInsights();
        this.renderBudgetHealth();
    }

    renderBudgetHealth() {
        const healthFill = document.getElementById('healthFill');
        const healthLabel = document.getElementById('healthLabel');
        const healthScore = document.getElementById('healthScore');
        const healthTip = document.getElementById('healthTip');

        if (!healthFill || !this.derived) return;

        // Calculate health score based on multiple factors
        let score = 100;

        // Factor 1: How aligned is spending with time elapsed? (40 points)
        const expectedSpendPercent = (this.derived.daysElapsed / this.profile.monthDays) * 100;
        const actualSpendPercent = (this.derived.totalSpent / this.profile.monthlyCredits) * 100;
        const alignmentScore = Math.max(0, 40 - Math.abs(actualSpendPercent - expectedSpendPercent));
        score = alignmentScore;

        // Factor 2: Burn rate vs target (30 points)
        const burnRatio = this.derived.burnRateOverall / this.derived.dailySafeLimit;
        if (burnRatio <= 1) {
            score += 30;
        } else if (burnRatio <= 1.2) {
            score += 20;
        } else if (burnRatio <= 1.5) {
            score += 10;
        }

        // Factor 3: Risk level bonus (20 points)
        if (this.derived.riskLevel === 'safe') {
            score += 20;
        } else if (this.derived.riskLevel === 'watch') {
            score += 10;
        }

        // Factor 4: Consistency bonus - low variance (10 points)
        if (this.derived.cycleExpenses.length >= 3) {
            const dailyTotals = {};
            this.derived.cycleExpenses.forEach(exp => {
                dailyTotals[exp.date] = (dailyTotals[exp.date] || 0) + exp.cost;
            });
            const totals = Object.values(dailyTotals);
            if (totals.length >= 2) {
                const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
                const variance = totals.reduce((acc, val) => acc + Math.pow(val - avg, 2), 0) / totals.length;
                const stdDev = Math.sqrt(variance);
                const cv = stdDev / avg; // Coefficient of variation
                if (cv < 0.3) score += 10;
                else if (cv < 0.5) score += 5;
            }
        }

        // Clamp score to 0-100
        score = Math.max(0, Math.min(100, Math.round(score)));

        // Update UI
        healthFill.style.width = `${score}%`;
        healthScore.textContent = `${score}/100`;

        // Determine status and color
        healthFill.classList.remove('excellent', 'good', 'warning', 'danger');
        healthLabel.classList.remove('excellent', 'warning', 'danger');

        if (score >= 80) {
            healthLabel.textContent = 'Excellent';
            healthLabel.classList.add('excellent');
            healthFill.classList.add('excellent');
            healthTip.textContent = 'Your spending is well within your budget.';
        } else if (score >= 60) {
            healthLabel.textContent = 'Good';
            healthFill.classList.add('good');
            healthTip.textContent = 'Your spending is on track.';
        } else if (score >= 40) {
            healthLabel.textContent = 'Needs Attention';
            healthLabel.classList.add('warning');
            healthFill.classList.add('warning');
            healthTip.textContent = 'Watch your spending. Try to stay closer to your daily limit.';
        } else {
            healthLabel.textContent = 'Critical';
            healthLabel.classList.add('danger');
            healthFill.classList.add('danger');
            healthTip.textContent = 'Your spending is high. Cut back immediately to avoid running out.';
        }
    }

    renderSavingsStreak() {
        const streakNumber = document.getElementById('streakNumber');
        const streakMessage = document.getElementById('streakMessage');
        const streakBadges = document.querySelectorAll('.streak-badge');

        // Calculate consecutive days under budget
        let streak = 0;
        for (let i = this.derived.daysElapsed - 1; i >= 0; i--) {
            const dateStr = addDays(this.profile.startDate, i);

            const dayExpenses = this.derived.cycleExpenses.filter(e => e.date === dateStr);
            const dayTotal = dayExpenses.reduce((sum, e) => sum + e.cost, 0);

            if (dayTotal > 0 && dayTotal <= this.derived.dailySafeLimit) {
                streak++;
            } else if (dayTotal > this.derived.dailySafeLimit) {
                break;
            }
        }

        streakNumber.textContent = streak;

        let nextMilestone;
        streakBadges.forEach(badge => {
            const requiredDays = Number(badge.dataset.days);
            const earned = streak >= requiredDays;
            badge.classList.toggle('earned', earned);
            badge.setAttribute('aria-label', `${requiredDays}-day milestone ${earned ? 'reached' : 'upcoming'}`);
            if (!earned && !nextMilestone) nextMilestone = requiredDays;
        });

        streakMessage.textContent = nextMilestone
            ? `Your next milestone is ${nextMilestone} days under budget.`
            : 'You reached the 30-day milestone.';
    }

    renderWeeklySavings() {
        const monthlySavingsEl = document.getElementById('weeklySavings');
        if (!monthlySavingsEl) return;

        const savingsComparison = document.getElementById('savingsComparison');
        const savingsFill = document.getElementById('savingsFill');
        const savingsTip = document.getElementById('savingsTip');

        // Calculate month savings (difference between ideal budget and actual spend)
        const idealSpend = this.derived.dailySafeLimit * this.derived.daysElapsed;
        const actualSpend = this.derived.totalSpent;
        const saved = Math.max(0, idealSpend - actualSpend);

        monthlySavingsEl.textContent = formatCurrency(saved);

        // Calculate fill percentage (saved vs ideal)
        const fillPercent = idealSpend > 0 ? Math.min(100, (saved / idealSpend) * 100) : 0;
        savingsFill.style.width = `${fillPercent}%`;

        // Update comparison text and tip
        if (saved > 0) {
            savingsComparison.textContent = `${Math.round(fillPercent)}% of budget saved`;
            if (this.derived.surplusOrDeficit > 500) {
                savingsTip.textContent = 'Amazing savings this month!';
            } else if (this.derived.surplusOrDeficit > 0) {
                savingsTip.textContent = 'Good progress! On track to finish with surplus.';
            } else {
                savingsTip.textContent = 'Keep it up! Every rupee saved counts.';
            }
        } else {
            savingsComparison.textContent = 'Over budget so far';
            if (this.derived.surplusOrDeficit < -200) {
                savingsTip.textContent = 'Consider reducing daily spend to avoid running out.';
            } else {
                savingsTip.textContent = 'Try smaller portions or veg options tomorrow.';
            }
        }
    }

    renderQuickStats() {
        const avgPerMeal = document.getElementById('avgPerMeal');
        const mostExpensiveDay = document.getElementById('mostExpensiveDay');
        const cheapestDay = document.getElementById('cheapestDay');

        // Calculate average per meal
        if (this.derived.cycleExpenses.length > 0) {
            const avg = this.derived.totalSpent / this.derived.cycleExpenses.length;
            avgPerMeal.textContent = formatCurrency(avg);
        } else {
            avgPerMeal.textContent = '₹0';
        }

        // Calculate most/cheapest days
        const dayTotals = {};
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        this.derived.cycleExpenses.forEach(exp => {
            const date = new Date(exp.date);
            const dayName = dayNames[date.getDay()];
            dayTotals[dayName] = (dayTotals[dayName] || 0) + exp.cost;
        });

        if (Object.keys(dayTotals).length > 0) {
            const sortedDays = Object.entries(dayTotals).sort((a, b) => b[1] - a[1]);
            mostExpensiveDay.textContent = sortedDays[0][0];
            cheapestDay.textContent = sortedDays[sortedDays.length - 1][0];
        } else {
            mostExpensiveDay.textContent = '--';
            cheapestDay.textContent = '--';
        }
    }

    renderMealInsights() {
        const topMealType = document.getElementById('topMealType');
        const mealsThisWeek = document.getElementById('mealsThisWeek');
        const favoriteItem = document.getElementById('favoriteItem');

        // Count meal types
        const mealCounts = {};
        const itemCounts = {};

        const today = new Date();
        let weekMeals = 0;

        this.derived.cycleExpenses.forEach(exp => {
            // Count all meal types
            mealCounts[exp.mealType] = (mealCounts[exp.mealType] || 0) + 1;
            itemCounts[exp.itemType] = (itemCounts[exp.itemType] || 0) + 1;

            // Count this week's meals
            const expDate = new Date(exp.date);
            const daysDiff = Math.floor((today - expDate) / (1000 * 60 * 60 * 24));
            if (daysDiff < 7) {
                weekMeals++;
            }
        });

        // Find top meal type
        const mealLabels = {
            breakfast: 'Breakfast',
            lunch: 'Lunch',
            snacks: 'Snacks',
            dinner: 'Dinner',
            other: 'Other'
        };

        const itemLabels = {
            veg: 'Veg',
            paneer: 'Paneer',
            chicken: 'Chicken',
            dessert: 'Dessert',
            beverage: 'Beverage',
            other: 'Other'
        };

        if (Object.keys(mealCounts).length > 0) {
            const topMeal = Object.entries(mealCounts).sort((a, b) => b[1] - a[1])[0];
            topMealType.textContent = mealLabels[topMeal[0]] || topMeal[0];
        } else {
            topMealType.textContent = '--';
        }

        mealsThisWeek.textContent = weekMeals;

        if (Object.keys(itemCounts).length > 0) {
            const topItem = Object.entries(itemCounts).sort((a, b) => b[1] - a[1])[0];
            favoriteItem.textContent = itemLabels[topItem[0]] || topItem[0];
        } else {
            favoriteItem.textContent = '--';
        }
    }

    renderSmartWidgets() {
        // Today's Context
        const contextCard = document.getElementById('contextCard');
        const contextInsights = document.getElementById('contextInsights');
        const insights = computeTodayContext(this.profile, this.derived.cycleExpenses, this.derived);

        if (insights.length > 0) {
            contextCard.classList.remove('hidden');
            contextInsights.innerHTML = insights.map(i => `
                <li class="context-item ${i.type}">
                    <span class="context-text">${i.text}</span>
                </li>
            `).join('');
        } else {
            contextCard.classList.add('hidden');
        }

        // Delta Strip (What changed since yesterday)
        const deltaStrip = document.getElementById('deltaStrip');
        const deltaItems = document.getElementById('deltaItems');
        const deltas = computeYesterdayDelta(this.profile, this.derived.cycleExpenses, this.derived);

        if (deltas.length > 0) {
            deltaStrip.classList.remove('hidden');
            deltaItems.innerHTML = deltas.map(d => `
                <span class="delta-item ${d.type}">
                    <span class="delta-text">${d.text}</span>
                </span>
            `).join('');
        } else {
            deltaStrip.classList.add('hidden');
        }

        // 3-Day Forecast
        const hasExpenses = this.derived.cycleExpenses.length > 0;
        document.getElementById('forecastBody').classList.toggle('hidden', !hasExpenses);
        document.getElementById('forecastEmpty').classList.toggle('hidden', hasExpenses);

        const forecasts = computeForecast(this.profile, this.derived.cycleExpenses, this.derived);
        forecasts.forEach((f, i) => {
            const forecastDate = new Date();
            forecastDate.setDate(forecastDate.getDate() + f.day);
            const forecastAmount = document.getElementById(`forecast${i + 1}`);
            forecastAmount.textContent = `${formatCurrency(f.safeSpend)} limit`;
            forecastAmount.previousElementSibling.textContent = i === 0 ? 'Tomorrow' : formatDateDisplay(formatDate(forecastDate));
            const riskEl = document.getElementById(`forecastRisk${i + 1}`);
            riskEl.textContent = f.riskLabel;
            riskEl.className = `forecast-risk ${f.risk}`;
        });
    }

    renderPersonalization() {
        // Spending Personality
        const personalityCard = document.getElementById('personalityCard');
        const personality = calculatePersonality(this.profile, this.derived.cycleExpenses, this.derived);

        if (personality) {
            personalityCard.classList.remove('hidden');
            document.getElementById('personalityLabel').textContent = personality.label;
            document.getElementById('personalityDesc').textContent = personality.desc;
        } else {
            personalityCard.classList.add('hidden');
        }

        // Personal Rules
        const rulesCard = document.getElementById('rulesCard');
        const rulesList = document.getElementById('rulesList');
        const rules = generatePersonalRules(this.profile, this.derived.cycleExpenses, this.derived);

        if (rules.length > 0) {
            rulesCard.classList.remove('hidden');
            rulesList.innerHTML = rules.map(r => `
                <li class="rule-item">• ${r}</li>
            `).join('');
        } else {
            rulesCard.classList.add('hidden');
        }

        // Month Narrative
        const narrativeCard = document.getElementById('narrativeCard');
        const narrativeBody = document.getElementById('narrativeBody');
        const narrative = generateMonthNarrative(this.profile, this.derived.cycleExpenses, this.derived);

        if (narrativeCard) {
            if (narrative) {
                narrativeCard.classList.remove('hidden');
                narrativeBody.innerHTML = `<p class="narrative-text">${narrative}</p>`;
            } else {
                narrativeCard.classList.add('hidden');
            }
        }
    }

    renderStatusStrip() {
        document.getElementById('totalCredits').textContent = formatCurrency(this.profile.monthlyCredits);
        document.getElementById('spentCredits').textContent = formatCurrency(this.derived.totalSpent);
        document.getElementById('remainingCredits').textContent = formatCurrency(this.derived.remainingCredits);
        document.getElementById('remainingDays').textContent = this.derived.remainingDays;

        document.getElementById('cycleLabel').textContent = formatCycleRange(this.profile.startDate, this.derived.endDate);
        document.getElementById('greeting').textContent = this.profile.userName?.trim()
            ? `Hi, ${this.profile.userName}. Here’s where your credits stand.`
            : 'Your mess credits at a glance.';

        // Update risk badge
        const badge = document.getElementById('riskBadge');
        const riskLabels = {
            safe: 'On track',
            watch: 'Watch spending',
            danger: 'At risk'
        };

        badge.className = `risk-badge badge-${this.derived.riskLevel}`;
        badge.querySelector('.risk-text').textContent = riskLabels[this.derived.riskLevel];
    }

    renderMetrics() {
        // Today's spend
        document.getElementById('todaySpend').textContent = formatCurrency(this.derived.todaySpend);
        document.getElementById('dailySafeLimit').textContent = formatCurrency(this.derived.dailySafeLimit);

        // Today's progress
        const overLimit = this.derived.todaySpend > this.derived.dailySafeLimit;
        const todayPercent = this.derived.dailySafeLimit > 0
            ? Math.min(100, (this.derived.todaySpend / this.derived.dailySafeLimit) * 100)
            : overLimit ? 100 : 0;
        document.getElementById('todayProgress').setAttribute('aria-valuenow', Math.round(todayPercent));
        const progressFill = document.getElementById('todayProgressFill');
        progressFill.style.width = `${todayPercent}%`;
        progressFill.className = 'progress-fill ' + (
            overLimit ? 'danger' : todayPercent > 80 ? 'risk' : 'safe'
        );

        // Today hint
        const todayHint = document.getElementById('todayHint');
        if (this.derived.today < this.profile.startDate) {
            todayHint.textContent = 'Your credit cycle hasn’t started yet.';
        } else if (this.derived.today > this.derived.endDate) {
            todayHint.textContent = 'This credit cycle has ended. Update your dates in Settings.';
        } else if (this.derived.todaySpend === 0) {
            todayHint.textContent = 'No expenses logged today.';
        } else if (this.derived.todaySpend > this.derived.dailySafeLimit) {
            todayHint.textContent = `Over limit by ${formatCurrency(this.derived.todaySpend - this.derived.dailySafeLimit)}`;
        } else {
            todayHint.textContent = `${formatCurrency(this.derived.dailySafeLimit - this.derived.todaySpend)} left in today’s limit.`;
        }

        // Burn rates
        document.getElementById('currentBurnRate').textContent = `${formatCurrency(this.derived.burnRateOverall)}/day`;
        document.getElementById('targetBurnRate').textContent = `${formatCurrency(this.derived.targetBurnRate)}/day`;
        document.getElementById('burnRate7d').textContent = `${formatCurrency(this.derived.burnRate7d)}/day`;

        // Month progress
        document.getElementById('daysInfo').textContent = `Day ${this.derived.daysElapsed} of ${this.profile.monthDays}`;
        const usedPercent = Math.round(this.derived.creditsUsedRatio * 100);
        document.getElementById('creditsUsedPercent').textContent = `${usedPercent}% used`;
        document.getElementById('timeProgress').style.width = `${Math.min(100, this.derived.timeElapsedRatio * 100)}%`;

        const creditsProgress = document.getElementById('creditsProgress');
        creditsProgress.style.width = `${Math.min(100, this.derived.creditsUsedRatio * 100)}%`;
        creditsProgress.classList.toggle('danger', this.derived.creditsUsedRatio > this.derived.timeElapsedRatio + 0.1);
    }

    renderPredictions() {
        const predictionMain = document.querySelector('#exhaustionCard .prediction-main');
        const detail = document.getElementById('surplusDeficit');
        const confidenceMeter = document.getElementById('confidenceMeter');
        const confidenceReason = document.getElementById('confidenceReason');
        const hasExpenses = this.derived.cycleExpenses.length > 0;
        const predicted = this.derived.predictedExhaustionDate;
        const end = this.derived.endDate;

        predictionMain.classList.toggle('hidden', !hasExpenses);
        confidenceMeter.classList.toggle('hidden', !hasExpenses);
        confidenceReason.classList.toggle('hidden', !hasExpenses);

        const predictionDate = predictionMain.querySelector('.prediction-date');
        const predictionLabel = predictionMain.querySelector('.prediction-label');
        if (!hasExpenses) {
            detail.textContent = 'Log an expense to see how long your credits could last.';
            detail.className = 'prediction-detail muted';
        } else if (!predicted || predicted > end) {
            predictionDate.textContent = 'On pace to last';
            predictionLabel.textContent = 'Based on your current spending';
            detail.textContent = this.derived.surplusOrDeficit > 0
                ? `Estimated leftover credits: ${formatCurrency(this.derived.surplusOrDeficit)}`
                : 'Your credits are projected to cover this cycle.';
            detail.className = 'prediction-detail prediction-safe';
        } else {
            predictionDate.textContent = formatDateDisplay(predicted);
            predictionLabel.textContent = 'Estimated run-out date';
            const daysShort = Math.round((new Date(end) - new Date(predicted)) / 86400000);
            detail.textContent = daysShort
                ? `Credits may run out ${daysShort} ${daysShort === 1 ? 'day' : 'days'} early.`
                : 'Credits may run out on the last day of this cycle.';
            detail.className = 'prediction-detail prediction-watch';
        }
        if (!hasExpenses) return;

        // Visual Confidence Meter
        const confidencePercent = getConfidencePercent(this.derived.cycleExpenses.length, this.derived.daysElapsed);
        const confidenceFill = document.getElementById('confidenceFill');
        const confidencePercentEl = document.getElementById('confidencePercent');
        confidenceFill.style.width = `${confidencePercent}%`;
        confidencePercentEl.textContent = `${confidencePercent}% confidence`;

        // Set color based on confidence
        if (confidencePercent >= 70) {
            confidenceFill.style.background = 'var(--safe)';
        } else if (confidencePercent >= 40) {
            confidenceFill.style.background = 'var(--warning)';
        } else {
            confidenceFill.style.background = 'var(--danger)';
        }

        // Confidence reason text
        if (confidencePercent < 30) {
            confidenceReason.textContent = `Low confidence · ${this.derived.cycleExpenses.length} ${this.derived.cycleExpenses.length === 1 ? 'entry' : 'entries'}`;
        } else if (confidencePercent < 60) {
            confidenceReason.textContent = 'Add more expenses for better predictions';
        } else {
            confidenceReason.textContent = 'Based on your logged spending';
        }
    }

    renderAdvice() {
        const container = document.getElementById('adviceContainer');
        const { cycleExpenses: expenses, today, endDate, dailySafeLimit, todaySpend } = this.derived;
        const advice = expenses.length ? generateAdvice(this.profile, this.derived, expenses) : [];
        const withinCycle = today >= this.profile.startDate && today <= endDate;
        const recommendation = document.getElementById('overviewAdvice');
        const recommendationLink = document.getElementById('recommendationLink');
        const priorityAdvice = advice.find(item => item.severity !== 'low');
        if (withinCycle) {
            const allowanceLeft = formatCurrency(Math.max(0, dailySafeLimit - todaySpend));
            recommendation.textContent = priorityAdvice?.message || `You have ${allowanceLeft} left in today’s allowance.`;
        } else {
            recommendation.textContent = today < this.profile.startDate
                ? 'Your credit cycle starts later. Review your dates if you need to track meals today.'
                : 'Your credit cycle has ended. Update your dates to start tracking the next cycle.';
        }
        recommendationLink.href = withinCycle ? '#insights' : '#settings';
        recommendationLink.querySelector('span').textContent = withinCycle ? 'View insights' : 'Review dates';

        if (advice.length === 0) {
            container.innerHTML = `
                <div class="advice-empty glass-card" id="adviceEmpty">
                    <p>Log expenses to get recommendations based on your spending.</p>
                </div>
            `;
            return;
        }

        container.innerHTML = advice.map(item => `
            <div class="advice-card glass-card ${item.severity}">
                <div class="advice-header">
                    <span class="advice-title">${item.title}</span>
                    <span class="advice-severity ${item.severity}">${item.severity === 'high' ? 'Immediate' :
                item.severity === 'medium' ? 'Recommended' : 'Tip'
            }</span>
                </div>
                <p class="advice-message">${item.message}</p>
            </div>
        `).join('');
    }

    renderHistory(ledgerOnly = false) {
        const count = this.expenses.length;
        // Entries are appended when logged. Reverse first so same-day ties show the newest entry first.
        const sorted = [...this.expenses].reverse().sort((a, b) => b.date.localeCompare(a.date));
        const template = document.getElementById('expenseRowTemplate');
        const categories = {
            veg: 'Veg', paneer: 'Paneer', chicken: 'Chicken',
            dessert: 'Dessert', beverage: 'Beverage', other: 'Other'
        };
        const meals = {
            breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner', other: 'Other'
        };

        const renderRows = (listId, expenses, allowDelete) => {
            const list = document.getElementById(listId);
            const rows = document.createDocumentFragment();

            expenses.forEach(expense => {
                const row = template.content.cloneNode(true);
                const category = categories[expense.itemType] || expense.itemType;
                const meal = meals[expense.mealType] || expense.mealType;
                const date = row.querySelector('time');
                const actions = row.querySelector('.expense-actions');

                row.querySelector('.expense-name').textContent = expense.notes || category;
                row.querySelector('.expense-meta').textContent = [
                    meal, expense.notes ? category : null, `×${expense.quantity}`
                ].filter(Boolean).join(' · ');
                row.querySelector('.expense-cost').textContent = formatCurrency(expense.cost);
                date.dateTime = expense.date;
                date.textContent = formatDateDisplay(expense.date);
                if (allowDelete) {
                    row.firstElementChild.dataset.expenseId = expense.id;
                    actions.querySelector('.expense-edit').setAttribute('aria-label', `Edit ${expense.notes || category} expense`);
                    actions.querySelector('.expense-delete').setAttribute('aria-label', `Delete ${expense.notes || category} expense`);
                } else {
                    actions.remove();
                }
                rows.append(row);
            });

            list.replaceChildren(rows);
        };

        if (!ledgerOnly) {
            renderRows('recentExpensesList', sorted.slice(0, 5), false);
            document.getElementById('recentExpensesEmpty').classList.toggle('hidden', count > 0);
        }

        const query = document.getElementById('expenseSearch').value.trim().toLowerCase();
        const meal = document.querySelector('#mealFilters [aria-pressed="true"]').dataset.mealFilter;
        const currentCycleOnly = document.getElementById('expenseDates').value === 'cycle';
        const filtered = sorted.filter(expense =>
            (!currentCycleOnly || (expense.date >= this.profile.startDate && expense.date <= this.derived.endDate)) &&
            (!meal || expense.mealType === meal) &&
            (!query || [expense.notes, categories[expense.itemType] || expense.itemType, meals[expense.mealType]]
                .some(value => String(value ?? '').toLowerCase().includes(query)))
        );
        renderRows('expensesList', filtered, true);
        document.querySelector('#expenseLedgerTotal strong').textContent = formatCurrency(
            filtered.reduce((sum, expense) => sum + expense.cost, 0)
        );
        const entryLabel = count === 1 ? 'entry' : 'entries';
        document.getElementById('expenseCount').textContent = query || meal || currentCycleOnly
            ? `${filtered.length} of ${count} ${entryLabel}`
            : `${count} ${entryLabel}`;
        document.getElementById('ledgerToolbar').classList.toggle('hidden', count === 0);
        document.getElementById('expensesEmpty').classList.toggle('hidden', count > 0);
        document.getElementById('expensesNoResults').classList.toggle('hidden', count === 0 || filtered.length > 0);
    }

    updateCyclePreview() {
        const formData = new FormData(document.getElementById('setupForm'));
        const start = formData.get('startDate');
        const valid = isCalendarDate(start) && Object.keys(this.validateSetupForm(formData)).length === 0;
        document.getElementById('cyclePreviewValues').hidden = !valid;
        document.getElementById('cyclePreviewEmpty').hidden = valid;
        if (!valid) return;

        const days = parseInt(formData.get('monthDays'), 10);
        const end = addDays(start, days - 1);
        document.getElementById('cyclePreviewDates').textContent = formatCycleRange(start, end);
        document.getElementById('cyclePreviewAverage').textContent = `${formatCurrency(Number(formData.get('monthlyCredits')) / days)} / day`;
    }

    populateSettingsForms() {
        document.getElementById('monthlyCredits').value = this.profile.monthlyCredits;
        document.getElementById('monthDays').value = this.profile.monthDays;
        document.getElementById('startDate').value = this.profile.startDate;
        document.getElementById('userType').value = this.profile.userType;
        document.querySelectorAll('input[name="vegetarian"]').forEach(input => {
            input.checked = (input.value === 'true') === Boolean(this.profile.preferences.vegetarian);
        });

        const prefs = this.profile.preferences;

        document.getElementById('riskTolerance').value = prefs.riskTolerance;
        document.getElementById('maxSpendPerDay').value = prefs.maxSpendPerDay || '';
        document.getElementById('weekendBoost').checked = prefs.weekendBoost;
        document.getElementById('examMode').checked = prefs.examMode;
        document.getElementById('warningThreshold').value = Math.round(prefs.notificationThresholds.warning * 100);
        document.getElementById('dangerThreshold').value = Math.round(prefs.notificationThresholds.danger * 100);

        this.updateCyclePreview();
        this.updateSafeLimitPreview();
    }
}

// ==========================================
// INITIALIZE APP
// ==========================================

let app;
document.addEventListener('DOMContentLoaded', () => {
    app = new UnmessifyApp();
});

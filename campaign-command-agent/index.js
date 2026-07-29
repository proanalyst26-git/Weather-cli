require('dotenv').config();
const Anthropic  = require('@anthropic-ai/sdk');
const nodemailer = require('nodemailer');
const cron       = require('node-cron');

const client = new Anthropic();

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const WEEKLY_BUDGET   = 500000;  // ₹5,00,000 total weekly ad spend — fixed pot
const MIN_SPEND       = 30000;   // ₹30,000 floor — never kill a region entirely
const MAX_SHIFT_PCT   = 0.35;    // max 35% shift from any single region in one week

const REGIONS = ['North', 'South', 'Mumbai', 'East', 'West'];

// ─── MOCK DATA — 4 weeks of campaign performance per region ──────────────────
// Replace with Google Sheets / Meta Ads API / Google Ads API when live

// Weekly spend (₹) — last 4 weeks
const SPEND_DATA = {
  North:  [95000,  97000,  98000,  100000],  // stable, solid performer
  South:  [115000, 118000, 120000, 122000],  // overfunded — spend keeps rising
  Mumbai: [68000,  69000,  70000,  70000],   // underfunded — starved of budget
  East:   [62000,  61000,  60000,  60000],   // slightly declining spend
  West:   [52000,  51000,  52000,  48000],   // stable, modest
};

// ROAS (Return on Ad Spend) — revenue generated per ₹1 spent
const ROAS_DATA = {
  North:  [2.8, 2.9, 2.9, 3.0],  // solid, improving slightly
  South:  [1.4, 1.2, 1.1, 1.0],  // deteriorating — every ₹1 spent earns ₹1 back
  Mumbai: [4.0, 4.2, 4.4, 4.6],  // star — every ₹1 earns ₹4.60, getting better
  East:   [2.1, 2.0, 2.1, 2.2],  // stable average
  West:   [2.5, 2.6, 2.5, 2.7],  // decent, consistent
};

// CTR % (Click Through Rate)
const CTR_DATA = {
  North:  [2.1, 2.2, 2.2, 2.3],
  South:  [1.0, 0.9, 0.8, 0.7],  // audience fatigue — CTR dropping
  Mumbai: [3.5, 3.7, 3.8, 4.0],  // rising — audience is responding
  East:   [1.6, 1.5, 1.6, 1.7],
  West:   [1.9, 2.0, 1.9, 2.1],
};

// Weekly conversions (orders placed)
const CONVERSION_DATA = {
  North:  [210, 218, 221, 228],
  South:  [125, 118, 112, 105],  // conversions falling despite rising spend
  Mumbai: [195, 208, 220, 234],  // conversions rising on flat/low spend
  East:   [98,  95,  97,  101],
  West:   [98, 100,  99,  103],
};

// ─── STEP 1: PREPROCESS ───────────────────────────────────────────────────────
// Calculate all metrics in JS — send Claude a structured interpretation brief
function preprocessData() {
  const summary = {};
  let totalCurrentSpend = 0;

  for (const region of REGIONS) {
    const spend       = SPEND_DATA[region];
    const roas        = ROAS_DATA[region];
    const ctr         = CTR_DATA[region];
    const conversions = CONVERSION_DATA[region];

    const currentSpend     = spend[3];
    const avgRoas4Wk       = +(roas.reduce((a, b) => a + b, 0) / 4).toFixed(2);
    const roasTrend        = +(roas[3] - roas[0]).toFixed(2);  // positive = improving
    const revenueGenerated = +(currentSpend * roas[3]).toFixed(0);
    const costPerConv      = +(currentSpend / conversions[3]).toFixed(0);
    const convTrend        = conversions[3] - conversions[0];
    const ctrCurrent       = ctr[3];
    const ctrTrend         = +(ctr[3] - ctr[0]).toFixed(1);
    const spendTrend       = spend[3] - spend[0];

    // Efficiency score: ROAS × CTR — higher = more efficient spend
    const efficiencyScore  = +(avgRoas4Wk * ctrCurrent).toFixed(2);

    summary[region] = {
      currentSpend,
      avgRoas4Wk,
      roasTrend,
      revenueGenerated,
      costPerConv,
      convTrend,
      ctrCurrent,
      ctrTrend,
      spendTrend,
      efficiencyScore,
    };

    totalCurrentSpend += currentSpend;
  }

  return { summary, totalCurrentSpend };
}

// ─── STEP 2: IDENTIFY REALLOCATION OPPORTUNITY ───────────────────────────────
// Logic: find the biggest waste (low ROAS + high spend) and biggest opportunity
// (high ROAS + low spend) — within budget constraints
function identifyReallocation(summary) {
  let wasteRegion       = null;
  let opportunityRegion = null;
  let worstScore        = Infinity;
  let bestScore         = -Infinity;

  for (const [region, data] of Object.entries(summary)) {
    // Waste = low efficiency score AND room to cut (above floor)
    if (data.efficiencyScore < worstScore && data.currentSpend > MIN_SPEND) {
      worstScore  = data.efficiencyScore;
      wasteRegion = region;
    }
    // Opportunity = high efficiency score AND ROAS improving
    if (data.efficiencyScore > bestScore && data.roasTrend >= 0) {
      bestScore         = data.efficiencyScore;
      opportunityRegion = region;
    }
  }

  if (!wasteRegion || !opportunityRegion || wasteRegion === opportunityRegion) {
    return null;
  }

  const wasteData  = summary[wasteRegion];
  const oppData    = summary[opportunityRegion];

  // Calculate how much we can shift — respect floor and 35% cap
  const maxCut    = Math.min(
    wasteData.currentSpend - MIN_SPEND,                    // can't go below floor
    wasteData.currentSpend * MAX_SHIFT_PCT                 // max 35% cut in one week
  );
  const shiftAmount = Math.round(maxCut / 10000) * 10000; // round to nearest ₹10k

  // Project revenue impact
  const revenueLost   = +(shiftAmount * wasteData.avgRoas4Wk).toFixed(0);
  const revenueGained = +(shiftAmount * oppData.avgRoas4Wk).toFixed(0);
  const netImpact     = revenueGained - revenueLost;

  return {
    from:           wasteRegion,
    to:             opportunityRegion,
    shiftAmount,
    newFromSpend:   wasteData.currentSpend - shiftAmount,
    newToSpend:     oppData.currentSpend + shiftAmount,
    fromRoas:       wasteData.avgRoas4Wk,
    toRoas:         oppData.avgRoas4Wk,
    revenueLost,
    revenueGained,
    netImpact,
    fromEfficiency: wasteData.efficiencyScore,
    toEfficiency:   oppData.efficiencyScore,
  };
}

// ─── STEP 3: CLAUDE ANALYSIS ──────────────────────────────────────────────────
async function analyzeWithClaude(summary, reallocation, totalSpend) {
  console.log('🧠 Sending to Claude...');

  const summaryText = REGIONS.map(region => {
    const d   = summary[region];
    const dir = d.roasTrend >= 0 ? '↑' : '↓';
    return (
      `${region.padEnd(8)}: ` +
      `Spend ₹${(d.currentSpend/1000).toFixed(0)}k  |  ` +
      `ROAS ${d.avgRoas4Wk}x ${dir}${Math.abs(d.roasTrend)}  |  ` +
      `CTR ${d.ctrCurrent}%  |  ` +
      `Conv ${CONVERSION_DATA[region][3]} (${d.convTrend >= 0 ? '+' : ''}${d.convTrend} vs 4wks ago)  |  ` +
      `Rev generated ₹${(d.revenueGenerated/1000).toFixed(0)}k  |  ` +
      `Efficiency score ${d.efficiencyScore}`
    );
  }).join('\n');

  const reallocText = reallocation
    ? `REALLOCATION IDENTIFIED BY SYSTEM:
From : ${reallocation.from} (ROAS ${reallocation.fromRoas}x, efficiency ${reallocation.fromEfficiency})
To   : ${reallocation.to} (ROAS ${reallocation.toRoas}x, efficiency ${reallocation.toEfficiency})
Shift: ₹${(reallocation.shiftAmount/1000).toFixed(0)}k
New ${reallocation.from} spend: ₹${(reallocation.newFromSpend/1000).toFixed(0)}k | New ${reallocation.to} spend: ₹${(reallocation.newToSpend/1000).toFixed(0)}k
Projected revenue LOST from cut : ₹${(reallocation.revenueLost/1000).toFixed(0)}k
Projected revenue GAINED from shift: ₹${(reallocation.revenueGained/1000).toFixed(0)}k
Net projected impact: +₹${(reallocation.netImpact/1000).toFixed(0)}k this week`
    : 'No clear reallocation opportunity — all regions performing within acceptable range.';

  const prompt = `You are the campaign intelligence engine for a D2C skincare brand running paid digital campaigns across India.

TOTAL WEEKLY BUDGET: ₹${(WEEKLY_BUDGET/1000).toFixed(0)}k (fixed — any increase in one region must be cut from another)
BUDGET CONSTRAINTS: Minimum ₹30k spend per region. Maximum 35% shift from any region in one week.

CAMPAIGN PERFORMANCE — THIS WEEK vs 4 WEEKS AGO:
${summaryText}

${reallocText}

Write the Monday morning campaign brief for the marketing director.
She has 3 minutes. She needs one decision.

Use EXACTLY this format:

💸 KEY FINDING
[One sentence. Where is budget being wasted and where is opportunity being starved?]

📊 WHY THIS REALLOCATION MAKES SENSE
[Connect ROAS trend + CTR trend + conversion trend. What do the cross-signals tell us?]

✅ RECOMMENDED REALLOCATION THIS WEEK
[Specific: Cut ₹Xk from [Region]. Add ₹Xk to [Region]. New budgets: [Region] = ₹Xk, [Region] = ₹Xk. Owner: [who approves this]. Deadline: [when].]

📈 PROJECTED IMPACT
[One sentence on expected revenue outcome if the reallocation is executed.]

👀 WATCH NEXT WEEK
[1 signal to monitor — what would confirm or challenge this decision?]

Be direct. State numbers. No hedging. No "it appears."`;

  const response = await client.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages:   [{ role: 'user', content: prompt }],
  });

  return response.content[0].text;
}

// ─── STEP 4: EMAIL DELIVERY ───────────────────────────────────────────────────
async function sendReport(analysis, summary, reallocation, totalSpend) {
  const transporter = nodemailer.createTransport({
    host: 'sandbox.smtp.mailtrap.io',
    port: 2525,
    auth: {
      user: process.env.MAILTRAP_USER,
      pass: process.env.MAILTRAP_PASS,
    },
  });

  const date = new Date().toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  const emailBody = `
CAMPAIGN COMMAND REPORT — ${date}
${'═'.repeat(58)}

${analysis}

${'─'.repeat(58)}
REGIONAL SNAPSHOT  |  Total Budget: ₹${(WEEKLY_BUDGET/1000).toFixed(0)}k
${'─'.repeat(58)}
${REGIONS.map(r => {
    const d   = summary[r];
    const flag = d.avgRoas4Wk < 1.5 ? ' ⚠️  LOW ROAS' : d.avgRoas4Wk > 4.0 ? ' 🚀 HIGH ROAS' : '';
    return (
      `${r.padEnd(8)}: Spend ₹${(d.currentSpend/1000).toFixed(0)}k  |  ` +
      `ROAS ${d.avgRoas4Wk}x  |  CTR ${d.ctrCurrent}%  |  ` +
      `Conv ${CONVERSION_DATA[r][3]}${flag}`
    );
  }).join('\n')}

${'─'.repeat(58)}
${reallocation
  ? `SYSTEM RECOMMENDATION: Move ₹${(reallocation.shiftAmount/1000).toFixed(0)}k from ${reallocation.from} → ${reallocation.to} | Net impact: +₹${(reallocation.netImpact/1000).toFixed(0)}k projected`
  : 'All regions within acceptable range — no reallocation required this week.'}
${'─'.repeat(58)}
Campaign Command Agent — automated every Monday 8:00am
github.com/proanalyst26-git/campaign-command-agent
`.trim();

  await transporter.sendMail({
    from:    '"Campaign Command Agent" <command@brandanalytics.ai>',
    to:      process.env.EMAIL_TO,
    subject: `💸 Campaign Command — ${date}`,
    text:    emailBody,
  });

  console.log('📧 Report delivered.');
}

// ─── MAIN PIPELINE ────────────────────────────────────────────────────────────
async function runCampaignCommand() {
  console.log('\n🚀 Campaign Command Agent starting...\n');

  console.log('📊 Step 1: Ingesting campaign data (spend + ROAS + CTR + conversions)...');
  const { summary, totalCurrentSpend } = preprocessData();
  console.log(`   Total current weekly spend: ₹${(totalCurrentSpend/1000).toFixed(0)}k`);

  console.log('🔍 Step 2: Identifying reallocation opportunity...');
  const reallocation = identifyReallocation(summary);
  if (reallocation) {
    console.log(`   ⚠️  Opportunity found: Move ₹${(reallocation.shiftAmount/1000).toFixed(0)}k from ${reallocation.from} → ${reallocation.to}`);
    console.log(`   Projected net impact: +₹${(reallocation.netImpact/1000).toFixed(0)}k revenue`);
  } else {
    console.log('   ✅ No critical reallocation needed this week.');
  }

  console.log('\n🧠 Step 3: Claude analysing spend efficiency and cross-signals...');
  const analysis = await analyzeWithClaude(summary, reallocation, totalCurrentSpend);
  console.log('\n─── Claude Output ───────────────────────────────────────────');
  console.log(analysis);
  console.log('─────────────────────────────────────────────────────────────\n');

  console.log('📧 Step 4: Sending campaign brief...');
  await sendReport(analysis, summary, reallocation, totalCurrentSpend);

  console.log('\n✅ Campaign Command complete.\n');
}

// ─── RUN ──────────────────────────────────────────────────────────────────────
if (process.argv[2] === 'now') {
  runCampaignCommand().catch(console.error);
} else {
  console.log('⏰ Campaign Command Agent scheduled — fires every Monday at 8:00am');
  cron.schedule('0 8 * * 1', () => {
    runCampaignCommand().catch(console.error);
  });
}
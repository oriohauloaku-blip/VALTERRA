/**
 * Valterra Capital - Financial Charts & Interactive Canvas Visuals
 * Institutional-grade charting for Binance / BlackRock / Coinbase level experience
 */

class ValterraCharts {
  constructor() {
    this.growthTimeframe = '30D';
    this.init();
  }

  init() {
    setTimeout(() => {
      this.initSparklines();
      this.initDonutChart();
      this.initGrowthChart();
      this.initAuthCanvases();
    }, 100);

    window.addEventListener('resize', () => {
      this.initGrowthChart();
      this.initDonutChart();
      this.initSparklines();
    });
  }

  // 1. Auth Ambient Canvas Animations
  initAuthCanvases() {
    ['signinCanvas', 'signupCanvas'].forEach(canvasId => {
      const canvas = document.getElementById(canvasId);
      if (!canvas) return;
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return;
      const parent = canvas.parentElement;
      let w = canvas.width = (parent && parent.offsetWidth) || 600;
      let h = canvas.height = (parent && parent.offsetHeight) || 800;

      const points = [];
      for (let i = 0; i < 40; i++) {
        points.push({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: (Math.random() - 0.5) * 0.6,
          vy: (Math.random() - 0.5) * 0.6,
          radius: Math.random() * 2 + 1
        });
      }

      function draw() {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.4)';
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.08)';

        points.forEach((p, idx) => {
          p.x += p.vx;
          p.y += p.vy;
          if (p.x < 0 || p.x > w) p.vx *= -1;
          if (p.y < 0 || p.y > h) p.vy *= -1;

          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fill();

          for (let j = idx + 1; j < points.length; j++) {
            const p2 = points[j];
            const dist = Math.hypot(p.x - p2.x, p.y - p2.y);
            if (dist < 120) {
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(p2.x, p2.y);
              ctx.stroke();
            }
          }
        });
        requestAnimationFrame(draw);
      }
      draw();
    });
  }

  // 2. Portfolio Growth Chart
  initGrowthChart() {
    const canvas = document.getElementById('growthChartCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * (window.devicePixelRatio || 1);
    canvas.height = rect.height * (window.devicePixelRatio || 1);
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);

    const w = rect.width;
    const h = rect.height;

    // Timeframe Data Sets
    const dataMap = {
      '24H': [123800, 124100, 123950, 124300, 124200, 124580],
      '7D':  [119000, 120500, 121200, 122400, 123100, 124000, 124580],
      '30D': [108000, 110500, 113200, 115000, 118400, 121000, 124580],
      '6M':  [94000, 99000, 104500, 111000, 117500, 124580],
      '1Y':  [78000, 85000, 93000, 102000, 114000, 124580],
      'ALL': [50000, 68000, 82000, 95000, 110000, 124580]
    };

    const depositsMap = {
      '24H': [111735, 111735, 111735, 111735, 111735, 111735],
      '7D':  [110000, 110000, 110000, 111735, 111735, 111735, 111735],
      '30D': [100000, 100000, 105000, 105000, 110000, 111735, 111735],
      '6M':  [85000, 90000, 95000, 100000, 105000, 111735],
      '1Y':  [70000, 75000, 85000, 95000, 105000, 111735],
      'ALL': [45000, 60000, 75000, 90000, 100000, 111735]
    };

    const userPortVal = Number(window.investorState?.user?.portfolioVal || 0);
    const userDepositVal = Number(window.investorState?.user?.liquidUSD || 0);

    let activeData;
    let activeDeposits;

    if (userPortVal === 0 && userDepositVal === 0) {
      activeData = [0, 0, 0, 0, 0, 0];
      activeDeposits = [0, 0, 0, 0, 0, 0];
    } else {
      activeData = (dataMap[this.growthTimeframe] || dataMap['30D']).map(v => (v / 124580) * userPortVal);
      activeDeposits = (depositsMap[this.growthTimeframe] || depositsMap['30D']).map(v => (v / 111735) * (userDepositVal || userPortVal));
    }

    ctx.clearRect(0, 0, w, h);

    // Draw Grid Lines
    ctx.strokeStyle = 'rgba(12, 69, 51, 0.08)';
    ctx.lineWidth = 1;
    for (let y = 30; y < h - 20; y += 50) {
      ctx.beginPath();
      ctx.moveTo(40, y);
      ctx.lineTo(w - 20, y);
      ctx.stroke();
    }

    const maxVal = Math.max(...activeData, 100) * 1.05;
    const minVal = Math.min(...activeDeposits, 0) * 0.9;

    const getX = (i, len) => 40 + (i / (len - 1)) * (w - 70);
    const getY = (val) => h - 30 - ((val - minVal) / (maxVal - minVal)) * (h - 70);

    // 1. Draw Deposits Line (if checked)
    const showDeposits = document.getElementById('chkDeposits')?.checked ?? true;
    if (showDeposits) {
      ctx.beginPath();
      activeDeposits.forEach((val, i) => {
        const x = getX(i, activeDeposits.length);
        const y = getY(val);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 2. Draw Portfolio Growth Gradient & Line (if checked)
    const showPortfolio = document.getElementById('chkPortfolioVal')?.checked ?? true;
    if (showPortfolio) {
      const grad = ctx.createLinearGradient(0, 20, 0, h);
      grad.addColorStop(0, 'rgba(12, 69, 51, 0.18)');
      grad.addColorStop(1, 'rgba(12, 69, 51, 0.0)');

      ctx.beginPath();
      activeData.forEach((val, i) => {
        const x = getX(i, activeData.length);
        const y = getY(val);
        if (i === 0) ctx.moveTo(x, y);
        else {
          const prevX = getX(i - 1, activeData.length);
          const prevY = getY(activeData[i - 1]);
          const cpX = (prevX + x) / 2;
          ctx.bezierCurveTo(cpX, prevY, cpX, y, x, y);
        }
      });
      ctx.lineTo(getX(activeData.length - 1, activeData.length), h - 30);
      ctx.lineTo(getX(0, activeData.length), h - 30);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Main line
      ctx.beginPath();
      activeData.forEach((val, i) => {
        const x = getX(i, activeData.length);
        const y = getY(val);
        if (i === 0) ctx.moveTo(x, y);
        else {
          const prevX = getX(i - 1, activeData.length);
          const prevY = getY(activeData[i - 1]);
          const cpX = (prevX + x) / 2;
          ctx.bezierCurveTo(cpX, prevY, cpX, y, x, y);
        }
      });
      ctx.strokeStyle = '#0C4533';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Glowing live dot on last point
      const lastX = getX(activeData.length - 1, activeData.length);
      const lastY = getY(activeData[activeData.length - 1]);
      ctx.beginPath();
      ctx.arc(lastX, lastY, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#0C4533';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  // 3. Asset Allocation Donut Chart
  initDonutChart() {
    const canvas = document.getElementById('donutChartCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const outerR = 85;
    const innerR = 60;

    const portVal = Number(window.investorState?.user?.portfolioVal || 0);

    const slices = [
      { label: 'BTC', pct: 0.40, color: '#F59E0B' },
      { label: 'Gold', pct: 0.30, color: '#D97706' },
      { label: 'ETH', pct: 0.15, color: '#0284C7' },
      { label: 'SOL', pct: 0.10, color: '#A855F7' },
      { label: 'Cash', pct: 0.05, color: '#0C855B' }
    ];

    ctx.clearRect(0, 0, w, h);

    if (portVal === 0) {
      // Clean unallocated placeholder ring
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
      ctx.arc(cx, cy, innerR, Math.PI * 2, 0, true);
      ctx.closePath();
      ctx.fillStyle = '#E6EFEA';
      ctx.fill();
    } else {
      let startAngle = -Math.PI / 2;
      slices.forEach(slice => {
        const endAngle = startAngle + slice.pct * (Math.PI * 2);
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, startAngle, endAngle);
        ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
        ctx.closePath();
        ctx.fillStyle = slice.color;
        ctx.fill();
        startAngle = endAngle;
      });
    }

    // Center Text
    ctx.fillStyle = '#0C4533';
    ctx.font = 'bold 15px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const centerLabel = portVal === 0 ? '$0.00' : (portVal >= 1000 ? '$' + (portVal / 1000).toFixed(1) + 'K' : '$' + portVal.toFixed(2));
    ctx.fillText(centerLabel, cx, cy - 8);
    ctx.fillStyle = '#647E73';
    ctx.font = '11px Inter, sans-serif';
    ctx.fillText(portVal === 0 ? 'Unallocated' : '100% Allocated', cx, cy + 12);
  }

  // 4. Live Market Widget Mini Sparklines
  initSparklines() {
    const sparkData = {
      sparkBtc: [65000, 66200, 65800, 67400, 68100, 68920],
      sparkEth: [3380, 3420, 3410, 3490, 3520, 3540],
      sparkBnb: [570, 582, 578, 590, 592, 595],
      sparkSol: [168, 172, 175, 179, 182, 184],
      sparkGold: [2640, 2655, 2650, 2670, 2678, 2684],
      sparkSilver: [30.8, 31.1, 31.0, 31.4, 31.6, 31.85]
    };

    Object.entries(sparkData).forEach(([canvasId, data]) => {
      const canvas = document.getElementById(canvasId);
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const min = Math.min(...data);
      const max = Math.max(...data);
      const getX = (i) => (i / (data.length - 1)) * w;
      const getY = (v) => h - 4 - ((v - min) / (max - min)) * (h - 8);

      ctx.beginPath();
      data.forEach((v, i) => {
        const x = getX(i);
        const y = getY(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }
}

const ArvexisCharts = ValterraCharts;

// Global Controller functions
window.changeGrowthTimeframe = function(tf, btn) {
  document.querySelectorAll('.inst-timeframe-selector .inst-tf-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const charts = window.valterraCharts || window.arvexisCharts;
  if (charts) {
    charts.growthTimeframe = tf;
    charts.initGrowthChart();
  }
};

window.renderGrowthChart = function() {
  const charts = window.valterraCharts || window.arvexisCharts;
  if (charts) {
    charts.initGrowthChart();
  }
};

window.valterraCharts = new ValterraCharts();
window.arvexisCharts = window.valterraCharts;

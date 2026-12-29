const landing = document.getElementById('landingPage');
const landingNav = landing.querySelector('.landing-nav');
const navGroup = landingNav.querySelector('.landing-nav-group');
const navToggle = landingNav.querySelector('.landing-nav-toggle');
const navLinks = landingNav.querySelector('.landing-nav-links');
const narrowNav = window.matchMedia('(max-width: 760px)');
const compactNavOffset = 88;
let navPinned = false;

window.addEventListener('scroll', updateLandingNav, { passive: true });
narrowNav.addEventListener('change', updateLandingNav);
updateLandingNav();

function updateLandingNav() {
    const compact = narrowNav.matches || window.scrollY > compactNavOffset;
    if (compact !== landingNav.classList.contains('is-compact')) closeLandingMenu();
    landingNav.classList.toggle('is-compact', compact);
}

function closeLandingMenu() {
    navPinned = false;
    navToggle.setAttribute('aria-expanded', 'false');
}

navToggle.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') navToggle.setAttribute('aria-expanded', 'true');
});
navGroup.addEventListener('pointerleave', () => {
    if (!navPinned && !navLinks.contains(document.activeElement)) closeLandingMenu();
});
navToggle.addEventListener('click', () => {
    if (navPinned) closeLandingMenu();
    else {
        navPinned = true;
        navToggle.setAttribute('aria-expanded', 'true');
    }
});
navLinks.addEventListener('click', event => {
    if (event.target.closest('a')) closeLandingMenu();
});
document.addEventListener('click', event => {
    if (!navGroup.contains(event.target)) closeLandingMenu();
});
navGroup.addEventListener('focusout', event => {
    if (!navGroup.contains(event.relatedTarget)) closeLandingMenu();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
        if (navGroup.contains(document.activeElement)) navToggle.focus();
        closeLandingMenu();
    }
});

if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const revealObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            entry.target.setAttribute('data-revealed', '');
            revealObserver.unobserve(entry.target);
        });
    }, { threshold: 0.06 });

    document.documentElement.classList.add('scroll-reveals');
    document.querySelectorAll('[data-reveal]').forEach(element => revealObserver.observe(element));
}

const sampleViews = [...landing.querySelectorAll('[data-demo-view]')];

function showSampleView(activeButton) {
    sampleViews.forEach(button => {
        const isActive = button === activeButton;
        button.setAttribute('aria-pressed', String(isActive));
        document.getElementById(button.dataset.demoView).hidden = !isActive;
    });
}

sampleViews.forEach(button => {
    button.addEventListener('click', () => showSampleView(button));
});
landing.querySelector('[data-try-forecast]').addEventListener('click', () => {
    const forecast = landing.querySelector('[data-demo-view="sampleForecast"]');
    showSampleView(forecast);
    forecast.focus({ preventScroll: true });
});

const rupees = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
});

function handleSelection(selector, update) {
    const buttons = landing.querySelectorAll(selector);
    buttons.forEach(button => {
        button.addEventListener('click', () => {
            buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
            update(button);
        });
    });
}

handleSelection('[data-sample-amount]', button => {
    document.getElementById('sampleRemaining').textContent = rupees.format(4200 - Number(button.dataset.sampleAmount));
});

handleSelection('[data-statement-view]', button => {
    const print = button.dataset.statementView === 'paper';
    document.getElementById('statementPreview').classList.toggle('is-paper', print);
    document.getElementById('statementLabel').textContent = print ? 'Sample print statement' : 'Sample dashboard';
});

handleSelection('[data-plan]', button => {
    const credits = Number(button.dataset.plan);
    document.getElementById('planTitlePreview').textContent = button.querySelector('strong').textContent;
    document.getElementById('planCreditPreview').textContent = rupees.format(credits);
    document.getElementById('planDailyPreview').textContent = rupees.format(credits / 30);
});

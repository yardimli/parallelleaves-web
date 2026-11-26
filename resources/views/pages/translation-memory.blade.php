<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Translation Memory</title>
	<link rel="stylesheet" href="{{ asset('vendor/bootstrap-icons/bootstrap-icons.css') }}">
	<link rel="stylesheet" href="{{ \App\Support\FrontendAsset::url('/dist/styles.css') }}">
</head>
<body class="bg-base-100 min-h-screen p-8 text-base-content">
<div class="container mx-auto max-w-7xl">
	<div class="flex justify-between items-center mb-6 pb-4 border-b border-base-300">
		<h1 class="text-4xl font-bold">Translation Memory</h1>
		<a href="/dashboard" class="btn btn-sm btn-outline">Back to Dashboard</a>
	</div>
	<div id="tm-container">
		<p>Loading...</p>
	</div>
</div>

<!-- NEW: Pass route parameters to frontend JS -->
<script>
	window.routeParams = {
		bookId: @json($bookId ?? null)
	};
</script>
<script src="{{ \App\Support\FrontendAsset::url('/js/api.js') }}"></script>
<script src="{{ \App\Support\FrontendAsset::url('/src/js/theme.js') }}"></script>
<script type="module" src="{{ \App\Support\FrontendAsset::url('/src/js/translation-memory.js') }}"></script>
</body>
</html>

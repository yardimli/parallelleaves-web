<!DOCTYPE html>
<html lang="en" class="h-full">
<head>
	<meta charset="UTF-8"/>
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="{{ asset('vendor/bootstrap-icons/bootstrap-icons.css') }}">
	<link rel="stylesheet" href="{{ \App\Support\FrontendAsset::url('/dist/styles.css') }}">
</head>
<body class="bg-transparent text-base-content">
<div id="editor-container" class="prose prose-sm dark:prose-invert max-w-none p-4 rounded-lg bg-accent/5"></div>
<script src="{{ \App\Support\FrontendAsset::url('/js/api.js') }}"></script>
<script src="{{ \App\Support\FrontendAsset::url('/dist/editor-iframe-bundle.js') }}"></script>
</body>
</html>

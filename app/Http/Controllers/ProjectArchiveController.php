<?php

namespace App\Http\Controllers;

use App\Services\ProjectArchive;
use Illuminate\Http\Request;

class ProjectArchiveController extends Controller
{
    public function store(Request $request, ProjectArchive $archives)
    {
        $request->validate(['archive' => 'required|file|max:25600']);
        $data = $archives->read($request->file('archive')->getRealPath());
        $book = $archives->import($data, $request->user()->id);
        return redirect('/chapter-editor/' . $book->id);
    }
}

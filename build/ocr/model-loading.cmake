# These libraries parse and optimize the model before the first prediction.
# SIMD kernels, MLAS, execution providers and the executor keep their upstream -O3.
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
  function(wupage_model_loading_options)
    foreach(lib IN ITEMS onnx onnx_proto libprotobuf-lite onnxruntime_graph onnxruntime_optimizer)
      target_compile_options(${lib} PRIVATE -Oz)
    endforeach()
  endfunction()
  cmake_language(DEFER CALL wupage_model_loading_options)
endif()
